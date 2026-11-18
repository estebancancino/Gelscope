"""CLI de administración contra una jobs.db de prueba (RF-27)."""
import json
import subprocess
import sys
import time
from pathlib import Path

import pytest

from gelscope_admin.cli import main
from gelscope_api.jobs_repo import JobsRepo
from gelscope_api.temp_store import TempStore

SHA = "a" * 64
RUNNING = "11111111-1111-4111-8111-111111111111"
QUEUED = "22222222-2222-4222-8222-222222222222"
OLD = "33333333-3333-4333-8333-333333333333"
DONE = "44444444-4444-4444-8444-444444444444"


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.delenv("MODEL_PATH", raising=False)
    monkeypatch.setenv("GELSCOPE_ENGINE", "auto")
    h = tmp_path / "datos"
    repo = JobsRepo(h / "jobs.db", time.time)
    store = TempStore(h / "tmp")
    for jid, ttl in ((RUNNING, 3600), (QUEUED, 3600), (OLD, -60), (DONE, 3600)):
        repo.create(jid, "full", SHA, "png", 10, 10, None, ttl)
        store.job_dir(jid).mkdir(parents=True)
        store.image_path(jid).write_bytes(b"imagen")
    repo.claim_next()  # RUNNING pasa a running
    repo.set_progress(RUNNING, "bands", 0.6)
    repo.close()
    (h / "logs").mkdir()
    (h / "logs" / "gelscope-api.log").write_text(
        "\n".join(f"2026-10-16 10:00:{i:02d} INFO gelscope.runner job={RUNNING if i % 2 else '-'} línea {i}" for i in range(10)) + "\n",
        encoding="utf-8")
    return h


def run(capsys, home, *argv):
    code = main(["--home", str(home), *argv])
    out = capsys.readouterr()
    return code, out.out, out.err


def test_status_muestra_cola_trabajo_en_curso_y_modelo(capsys, home):
    code, out, _ = run(capsys, home, "status")
    assert code == 0
    assert "3 en espera, 1 en ejecución" in out
    assert RUNNING in out and "bands" in out and "60%" in out
    assert "gelscope-classic" in out
    assert "Carpetas en tmp/ : 4" in out


def test_status_json(capsys, home):
    code, out, _ = run(capsys, home, "status", "--json")
    data = json.loads(out)
    assert code == 0
    assert data["queue"] == {"pending": 3, "running": 1}
    assert data["runningJob"]["jobId"] == RUNNING
    assert data["model"]["name"] == "gelscope-classic"
    assert data["tmpDirs"] == 4


def test_status_informa_la_version_del_modelo_con_pesos(capsys, home, tmp_path, monkeypatch):
    weights = tmp_path / "gelgenie-resnet18-v2.pt"
    weights.write_bytes(b"x")
    monkeypatch.setenv("MODEL_PATH", str(weights))
    _, out, _ = run(capsys, home, "status", "--json")
    assert json.loads(out)["model"] == {"name": "gelscope-unet", "version": "gelgenie-resnet18-v2", "loaded": True}


def test_jobs_list_y_filtro(capsys, home):
    code, out, _ = run(capsys, home, "jobs", "list")
    assert code == 0 and all(j in out for j in (RUNNING, QUEUED, OLD, DONE))
    _, out, _ = run(capsys, home, "jobs", "list", "--state", "running", "--json")
    assert [j["jobId"] for j in json.loads(out)] == [RUNNING]
    _, out, _ = run(capsys, home, "jobs", "list", "--limit", "2", "--json")
    assert len(json.loads(out)) == 2


def test_jobs_show(capsys, home):
    code, out, _ = run(capsys, home, "jobs", "show", OLD)
    data = json.loads(out)
    assert code == 0 and data["expired"] is True and data["tempFiles"] == ["image.bin"]
    code, _, err = run(capsys, home, "jobs", "show", "no-existe")
    assert code == 2 and "No existe el trabajo" in err


def test_logs_tail(capsys, home):
    _, out, _ = run(capsys, home, "logs", "tail", "-n", "3")
    assert out.strip().splitlines()[-1].endswith("línea 9") and len(out.strip().splitlines()) == 3
    _, out, _ = run(capsys, home, "logs", "tail", "--job", RUNNING, "-n", "100")
    assert len(out.strip().splitlines()) == 5 and all(RUNNING in ln for ln in out.splitlines())


def test_purge_expired_borra_temporales_y_marca_expirados(capsys, home):
    code, out, _ = run(capsys, home, "purge", "--expired")
    assert code == 0 and "purgados: 1" in out
    assert not (home / "tmp" / OLD).exists()
    assert (home / "tmp" / RUNNING).exists()  # los vigentes no se tocan
    _, out, _ = run(capsys, home, "jobs", "show", OLD)
    assert json.loads(out)["state"] == "expired"


def test_purge_de_un_trabajo(capsys, home):
    code, out, _ = run(capsys, home, "purge", QUEUED)
    assert code == 0 and "eliminados" in out and not (home / "tmp" / QUEUED).exists()
    _, out, _ = run(capsys, home, "jobs", "show", QUEUED)
    assert json.loads(out)["state"] == "cancelled"
    code, _, err = run(capsys, home, "purge", "no-existe")
    assert code == 2 and "No existe" in err


def test_purge_exige_una_opcion(capsys, home):
    assert run(capsys, home, "purge")[0] == 1
    assert run(capsys, home, "purge", "--expired", QUEUED)[0] == 1


def test_carpeta_inexistente(capsys, tmp_path):
    code, _, err = run(capsys, tmp_path / "nada", "status")
    assert code == 1 and "No existe" in err


def test_se_ejecuta_como_modulo(home):
    api_dir = Path(__file__).resolve().parents[1]
    cmd = [sys.executable, "-m", "gelscope_admin", "--home", str(home), "status", "--json"]
    r = subprocess.run(cmd, cwd=api_dir, capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0 and json.loads(r.stdout)["queue"]["running"] == 1
