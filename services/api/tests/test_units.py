"""Pruebas unitarias: temp_store, jobs_repo, schemas, errores."""
import io
import sqlite3

import pytest

from gelscope_api.errors import ImageTooLarge, JobNotFound
from gelscope_api.jobs_repo import JobsRepo, iso
from gelscope_api.schemas import Band, Spec
from gelscope_api.temp_store import TempStore, detect_format, purge_job


def test_detect_format():
    assert detect_format(b"II*\x00....") == "tiff"
    assert detect_format(b"MM\x00*....") == "tiff"
    assert detect_format(b"\x89PNG\r\n\x1a\nxx") == "png"
    assert detect_format(b"\xff\xd8\xff\xe0") == "jpeg"
    assert detect_format(b"GIF89a") is None


def test_save_upload_limite_y_limpieza(tmp_path):
    store = TempStore(tmp_path)
    sha, fmt = store.save_upload("j1", io.BytesIO(b"\xff\xd8\xff" + b"a" * 10), 100)
    assert fmt == "jpeg" and len(sha) == 64
    with pytest.raises(ImageTooLarge):
        store.save_upload("j2", io.BytesIO(b"x" * 200), 100)
    assert not store.job_dir("j2").exists()
    assert store.delete_job("j1") is True


def test_repo_cola_en_orden_y_un_trabajo_a_la_vez(tmp_path):
    repo = JobsRepo(tmp_path / "jobs.db", lambda: 1000.0)
    for i in range(3):
        repo.create(f"j{i}", "full", "a" * 64, "png", 1, 1, None, 3600)
    first = repo.claim_next()
    assert first.job_id == "j0" and repo.claim_next() is None
    assert repo.queue_position(repo.get("j2")) == 2
    assert repo.finish("j0", "completed") and repo.finish("j0", "failed") is False
    assert repo.claim_next().job_id == "j1"
    with pytest.raises(sqlite3.IntegrityError):
        repo.create("j1", "full", "a" * 64, "png", 1, 1, None, 3600)
    assert repo.counts() == (1, 1)


def test_repo_apply_delete_reglas(tmp_path):
    repo = JobsRepo(tmp_path / "jobs.db", lambda: 1000.0)
    repo.create("a", "full", "a" * 64, "png", 1, 1, None, 3600)
    assert repo.apply_delete("a", "cancelled").state == "cancelled"
    repo.create("b", "full", "a" * 64, "png", 1, 1, None, 3600)
    repo.claim_next()
    repo.finish("b", "completed")
    assert repo.apply_delete("b", "cancelled").state == "completed"  # borrar datos no cambia estado
    with pytest.raises(KeyError):
        repo.apply_delete("zz", "cancelled")


def test_purge_job_borra_carpeta(tmp_path):
    repo = JobsRepo(tmp_path / "jobs.db", lambda: 1000.0)
    store = TempStore(tmp_path / "tmp")
    repo.create("a", "full", "a" * 64, "png", 1, 1, None, 3600)
    store.job_dir("a").mkdir()
    store.image_path("a").write_bytes(b"x")
    assert purge_job(repo, store, "a").state == "cancelled"
    assert not store.job_dir("a").exists()


def test_schemas_omiten_none_pero_conservan_peso_nulo():
    spec = Spec(bandThreshold=0.5, questionableThreshold=0.7)
    assert spec.model_dump(mode="json") == {"rotationDeg": 0, "bandThreshold": 0.5,
                                            "questionableThreshold": 0.7}
    band = Band(id="b-1-1", box={"x": 0, "y": 0, "width": 1, "height": 1}, yCenter=0.5,
                confidence=1, molecularWeight=None, questionable=False, reasons=[])
    assert band.model_dump(mode="json")["molecularWeight"] is None


def test_errores_y_fechas():
    p = JobNotFound(job_id="x").problem()
    assert p["status"] == 404 and p["code"] == "job_not_found"
    assert p["type"] == "https://gelscope/errors/job-not-found"
    assert iso(86400 * 365)[-6] in "+-"  # zona horaria presente


def test_load_gray_normaliza_por_la_profundidad_real(tmp_path):
    import numpy as np
    import pytest
    import tifffile

    from gelscope_api.engine.base import EngineError
    from gelscope_api.engine.imageio import load_gray
    rng = np.random.default_rng(0)
    t12 = tmp_path / "doce.tif"
    tifffile.imwrite(t12, rng.integers(0, 4096, (40, 50), dtype=np.uint16))  # 12 bits en uint16
    assert load_gray(t12).data.max() == pytest.approx(1.0, abs=0.01)
    t16 = tmp_path / "diecis.tif"
    tifffile.imwrite(t16, rng.integers(0, 60000, (40, 50), dtype=np.uint16))
    assert 0.9 < load_gray(t16).data.max() <= 60000 / 65535 + 1e-6
    rgb = tmp_path / "rgb.tif"
    tifffile.imwrite(rgb, rng.integers(0, 100, (40, 50, 3), dtype=np.uint8), photometric="rgb")
    assert load_gray(rgb).data.max() < 0.45  # un RGB de 8 bits no se estira por rango
    bad = tmp_path / "nan.tif"
    arr = np.full((20, 20), 0.5, np.float32)
    arr[3, 3] = np.nan
    tifffile.imwrite(bad, arr)
    with pytest.raises(EngineError, match="NaN"):
        load_gray(bad)
