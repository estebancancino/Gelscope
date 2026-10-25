"""Carga segura de pesos (RNF-SEG), estado degraded de /health (RNF-DIS-02) y rejilla de pocos carriles (RF-08)."""
import numpy as np
import pytest
from fastapi.testclient import TestClient

from gelscope_api.config import Settings
from gelscope_api.engine import lanes as L
from gelscope_api.engine.base import EngineError
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.engine.unet import (
    extract_state_dict,
    file_sha256,
    load_checkpoint,
    load_torch_predictor,
    raw_lanes_from_mask,
)
from gelscope_api.main import create_app, select_engine
from gelscope_api.schemas import Spec


@pytest.fixture
def torch():
    """Solo las pruebas de pesos necesitan PyTorch; las demás corren sin él."""
    pytest.importorskip("segmentation_models_pytorch")
    return pytest.importorskip("torch")


class Malicious:
    """Pickle que ejecutaría código al cargarse con weights_only=False."""
    def __reduce__(self):
        return (print, ("ejecutado",))


def test_load_checkpoint_rechaza_pickle_con_codigo_por_defecto(torch, tmp_path, capsys):
    p = tmp_path / "malo.pth"
    torch.save({"network": {}, "x": Malicious()}, p)
    with pytest.raises(EngineError, match="pickle completo"):
        load_checkpoint(p)
    assert "ejecutado" not in capsys.readouterr().out
    load_checkpoint(p, allow_unsafe=True)  # solo con la variable explícita
    assert "ejecutado" in capsys.readouterr().out


def test_load_checkpoint_distingue_archivo_corrupto_de_pickle_con_codigo(torch, tmp_path):
    p = tmp_path / "roto.pth"
    p.write_bytes(b"x" * 50)
    with pytest.raises(EngineError, match="corrupto") as exc:
        load_checkpoint(p)
    assert "MODEL_ALLOW_UNSAFE_PICKLE" not in str(exc.value)


def test_load_checkpoint_verifica_sha256(torch, tmp_path):
    p = tmp_path / "pesos.pth"
    torch.save({"network": {"w": torch.zeros(2)}, "epoch": 3}, p)
    assert load_checkpoint(p, file_sha256(p))["epoch"] == 3
    with pytest.raises(EngineError, match="SHA-256"):
        load_checkpoint(p, "0" * 64)


def test_load_torch_predictor_ida_y_vuelta_con_formato_gelgenie(torch, tmp_path):
    import segmentation_models_pytorch as smp
    model = smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=2)
    opt = torch.optim.Adam(model.parameters())
    p = tmp_path / "gg.pth"
    torch.save({"network": model.state_dict(), "optimizer": opt.state_dict(),
                "scheduler": torch.optim.lr_scheduler.CosineAnnealingLR(opt, 10).state_dict(),
                "epoch": 7}, p)
    predict = load_torch_predictor(p, sha256=file_sha256(p))
    out = predict(np.random.default_rng(0).random((70, 90), dtype=np.float32))
    assert out.shape == (70, 90) and 0.0 <= out.min() and out.max() <= 1.0
    assert set(extract_state_dict({"network": {"a": 1}})) == {"a"}


def test_modelo_que_no_carga_deja_la_api_degraded(tmp_path):
    bad = tmp_path / "malo.pth"
    bad.write_bytes(b"no son pesos")
    s = Settings(home=tmp_path / "h", model_path=str(bad), purge_interval_seconds=3600)
    eng, issue = select_engine(s)
    assert isinstance(eng, ClassicEngine) and "No se pudo cargar el modelo" in issue
    with TestClient(create_app(s)) as c:
        body = c.get("/v1/health").json()
    assert body["status"] == "degraded" and "motor clásico" in body["warning"]


def test_warning_de_health_es_corto_y_de_una_linea(tmp_path, monkeypatch):
    import gelscope_api.engine.unet as unet_mod

    def boom(*_a, **_k):
        raise RuntimeError("Missing key(s):\n" + "\n".join(f"clave.{i}" for i in range(500)))
    monkeypatch.setattr(unet_mod, "load_torch_predictor", boom)
    f = tmp_path / "w.pth"
    f.write_bytes(b"x")
    _, issue = select_engine(Settings(home=tmp_path, model_path=str(f)))
    assert issue and len(issue) <= 300 and "\n" not in issue and "RuntimeError" in issue


def test_model_sha256_se_normaliza(monkeypatch):
    monkeypatch.setenv("MODEL_SHA256", "  ABCDEF \n")
    assert Settings.from_env().model_sha256 == "abcdef"


def test_health_ok_sin_model_path_no_advierte(client):
    body = client.get("/v1/health").json()
    assert body["status"] == "ok" and "warning" not in body


def _grid_mask(n, pitch, width, first):
    gray = np.full((400, width), 0.02, np.float32)
    gray[:, first - pitch // 2: first + pitch * (n - 1) + pitch // 2] = 0.15
    prob = np.zeros_like(gray)
    for k in range(n):
        cx = first + k * pitch
        hw = int(0.35 * pitch)  # la banda ocupa ≈70 % del carril
        gray[200:210, cx - hw: cx + hw] = 0.9
        prob[200:210, cx - hw: cx + hw] = 0.95
    return gray, prob


@pytest.mark.parametrize("n,pitch,width", [(3, 250, 800), (4, 200, 800), (2, 300, 800)])
def test_pocos_carriles_que_ocupan_la_imagen_conservan_el_paso(n, pitch, width):
    first = pitch // 2
    gray, prob = _grid_mask(n, pitch, width, first)
    lanes = raw_lanes_from_mask(prob, None, 0, 0, gray=gray)
    assert [len(ln.bands) for ln in lanes] == [1] * n
    assert len(lanes) == n


def test_estimate_pitch_acepta_pasos_de_mas_del_20_por_ciento_del_ancho():
    assert L.estimate_pitch([100, 300, 500, 700], 800, band_width=140) == pytest.approx(200, abs=3)


@pytest.mark.parametrize("width,pitch,occupied", [(2000, 342, [0, 2, 4]), (1200, 205, [0, 2, 4]),
                                                  (800, 100, [0, 2, 4, 6]), (1500, 150, [1, 3, 5, 7])])
def test_estimate_pitch_con_carriles_alternos_no_toma_un_multiplo(width, pitch, occupied):
    centers = [50 + k * pitch for k in occupied]
    assert L.estimate_pitch(centers, width, band_width=0.7 * pitch) == pytest.approx(pitch, rel=0.03)


def test_separadores_duplicados_no_crean_carriles_de_ancho_cero():
    prob = np.zeros((200, 1000), np.float32)
    prob[50:60, 100:200] = 0.9
    spec = Spec(bandThreshold=0.5, questionableThreshold=0.7, laneSeparatorsX=[900, 300, 300])
    lanes = raw_lanes_from_mask(prob, spec, 0, 0)
    assert all(ln.x1 > ln.x0 for ln in lanes) and len(lanes) == 3


def test_el_bucle_del_ejecutor_sobrevive_a_un_error_transitorio_de_sqlite(make_client, monkeypatch):
    import sqlite3
    import time

    from conftest import wait_state
    c = make_client()
    runner = c.app.state.runner
    real = c.app.state.repo.claim_next
    calls = {"n": 0}

    def flaky():
        calls["n"] += 1
        if calls["n"] == 1:
            raise sqlite3.OperationalError("database is locked")
        return real()

    monkeypatch.setattr(c.app.state.repo, "claim_next", flaky)
    deadline = time.time() + 6
    while calls["n"] < 3 and time.time() < deadline:
        time.sleep(0.1)
    assert calls["n"] >= 3 and runner.alive  # reintentó tras el error y sigue vivo
    assert c.get("/v1/health").json()["status"] == "ok"
    _ = wait_state  # el flujo completo de trabajos ya está cubierto en test_api.py


def test_purga_de_huerfanos_respeta_la_subida_en_curso(tmp_path):
    from gelscope_api.jobs_repo import JobsRepo
    from gelscope_api.temp_store import TempStore, UploadInProgress, purge_expired
    now = time_now = __import__("time").time()
    repo, store = JobsRepo(tmp_path / "j.db", lambda: now), TempStore(tmp_path / "tmp")
    job = "5b8f3c2e-0000-4000-8000-0000000000aa"
    with store.reserve(job):
        store.job_dir(job).mkdir()
        (store.job_dir(job) / "image.bin").write_bytes(b"x")
        with pytest.raises(UploadInProgress):  # una segunda subida con el mismo jobId no pisa la primera
            with store.reserve(job):
                pass
        purge_expired(repo, store, time_now)
        assert store.job_dir(job).exists()  # reservada: no se barre
    purge_expired(repo, store, time_now)
    assert not store.job_dir(job).exists()  # liberada y sin fila: huérfana


def test_subida_simultanea_mismo_jobid_responde_503_con_retry_after(client):
    from conftest import form, png_bytes
    data = png_bytes()
    job_id, req = form(data)
    with client.app.state.store.reserve(job_id):  # otra subida con ese id está en curso
        r = client.post("/v1/jobs", **req)
    assert r.status_code == 503
    assert r.json()["code"] == "service_unavailable"
    assert r.headers["retry-after"] == "1"
    assert client.post("/v1/jobs", **form(data, job_id=job_id)[1]).status_code == 202  # liberada


def test_multipart_grande_se_vuelca_dentro_de_tmp_y_no_queda_nada(client):
    import tempfile
    from pathlib import Path

    from conftest import form, png_bytes, tmp_files
    uploads = client.settings.tmp_dir / "_uploads"
    assert Path(tempfile.gettempdir()) == uploads  # Starlette crea sus temporales aquí
    seen: list[str] = []
    store = client.app.state.store
    original = store.save_upload

    def spy(job_id, src, max_bytes):
        seen.extend(str(p) for p in uploads.iterdir())  # el spool de >1 MiB ya está en disco
        return original(job_id, src, max_bytes)

    store.save_upload = spy
    _, req = form(png_bytes(width=1000, height=700))  # ruido: ~2 MB, supera el 1 MiB del spool
    client.post("/v1/jobs", **req)  # las dimensiones declaradas no coinciden (415): da igual
    assert seen, "el multipart de 2 MB debió volcarse a tmp/_uploads"
    assert list(uploads.iterdir()) == []  # Starlette lo cierra al terminar la petición
    assert all(uploads not in p.parents for p in tmp_files(client))


def test_arranque_barre_multipart_huerfano_y_purga_no_lo_cuenta_como_trabajo(tmp_path):
    import time

    from gelscope_api.jobs_repo import JobsRepo
    from gelscope_api.temp_store import TempStore, purge_expired
    store = TempStore(tmp_path / "tmp")
    stale = store.uploads_dir / "tmpabc"
    stale.write_bytes(b"x")
    purge_expired(JobsRepo(tmp_path / "j.db", time.time), store, time.time())
    assert stale.exists() and store.job_dirs() == []  # reciente: ni se borra ni es un trabajo
    store.route_system_temp_here()
    assert not stale.exists()


def test_purga_con_gracia_no_borra_carpetas_recientes(tmp_path):
    import time

    from gelscope_api.jobs_repo import JobsRepo
    from gelscope_api.temp_store import TempStore, purge_expired
    repo, store = JobsRepo(tmp_path / "j.db", time.time), TempStore(tmp_path / "tmp")
    store.job_dir("reciente").mkdir()
    purge_expired(repo, store, time.time(), orphan_grace_seconds=120)  # el CLI corre en otro proceso
    assert store.job_dir("reciente").exists()
    purge_expired(repo, store, time.time())
    assert not store.job_dir("reciente").exists()


def test_cerrar_la_api_espera_al_hilo_del_motor_y_lo_cancela(tmp_path):
    import threading
    import time

    from conftest import form, png_bytes

    from gelscope_api.engine.base import Engine, JobCancelled

    started, finished = threading.Event(), threading.Event()

    class Slow(Engine):
        name, version, loaded = "lento", "0", True

        def analyze(self, image, spec, task, on_progress, is_cancelled):
            started.set()
            for _ in range(200):
                if is_cancelled():
                    finished.set()
                    raise JobCancelled
                time.sleep(0.05)
            finished.set()
            raise AssertionError("no se canceló")

    s = Settings(home=tmp_path / "h", purge_interval_seconds=3600)
    with TestClient(create_app(s, Slow())) as c:
        _, kw = form(png_bytes(3))
        assert c.post("/v1/jobs", **kw).status_code == 202
        assert started.wait(5)
    # al salir del contexto (lifespan) el hilo ya terminó: no queda vivo con la base cerrada
    assert finished.is_set()


def test_si_el_motor_no_termina_al_cerrar_no_se_cierra_la_base(tmp_path):
    import threading

    from conftest import form, png_bytes

    from gelscope_api.engine.base import Engine

    started, release = threading.Event(), threading.Event()

    class Stubborn(Engine):  # ignora la cancelación hasta que la prueba lo libere
        name, version, loaded = "terco", "0", True

        def analyze(self, image, spec, task, on_progress, is_cancelled):
            started.set()
            release.wait(10)
            on_progress("bands", 0.5)  # escribe en la base después del cierre pedido
            from gelscope_api.engine.base import JobCancelled
            raise JobCancelled

    s = Settings(home=tmp_path / "h", purge_interval_seconds=3600)
    app = create_app(s, Stubborn())
    runner = app.state.runner
    original = runner.stop
    results = []

    async def short_stop():
        results.append(await original(timeout=0.3))
        return results[-1]

    runner.stop = short_stop
    with TestClient(app) as c:
        _, kw = form(png_bytes(4))
        assert c.post("/v1/jobs", **kw).status_code == 202
        assert started.wait(5)
    assert results == [False]
    app.state.repo.counts()  # la base sigue abierta: no lanza ProgrammingError
    release.set()
