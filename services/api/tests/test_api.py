"""Pruebas de la API de fase 1: RF-06, RF-07, RF-27, RNF-SEG-02, RNF-DIS-02."""
import hashlib
import threading
import time

from conftest import SPEC, form, png_bytes, tmp_files, wait_idle, wait_state

from gelscope_api.engine.base import Engine
from gelscope_api.engine.fake import FakeEngine
from gelscope_api.schemas import AnalysisResult


def post(client, data, **kw):
    job_id, req = form(data, **kw)
    return job_id, client.post("/v1/jobs", **req)


def test_health(client):
    r = client.get("/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["limits"] == {"maxImageBytes": 52428800, "jobTtlSeconds": 3600}
    assert body["model"]["loaded"] is True


def test_health_503_sin_modelo(make_client):
    class Unloaded(FakeEngine):
        loaded = False

    r = make_client(Unloaded()).get("/v1/health")
    assert r.status_code == 503
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["code"] == "service_unavailable"
    assert "retry-after" in r.headers


def test_flujo_completo_y_sin_archivos_en_tmp(client):
    job_id, r = post(client, png_bytes())
    assert r.status_code == 202
    assert r.headers["location"] == f"/v1/jobs/{job_id}"
    assert r.json()["state"] in ("queued", "running")
    st = wait_state(client, job_id, {"completed"})
    assert st["progress"] == 1
    # la imagen se borra al terminar el ciclo; solo queda el resultado
    assert sorted(p.name for p in tmp_files(client)) == [job_id, "result.json"]
    assert not client.settings.tmp_dir.joinpath(job_id, "image.bin").exists()
    res = client.get(f"/v1/jobs/{job_id}/result")
    assert res.status_code == 200
    parsed = AnalysisResult.model_validate(res.json())
    assert str(parsed.jobId) == job_id and parsed.task == "full"
    assert res.json()["lanes"][0]["bands"][0]["molecularWeight"] == {"value": 10000, "unit": "bp"}
    d = client.delete(f"/v1/jobs/{job_id}")
    assert d.status_code == 200 and d.json()["tempDataDeleted"] is True
    assert tmp_files(client) == []
    assert client.delete(f"/v1/jobs/{job_id}").status_code == 200  # idempotente


def test_task_lanes_sin_bandas_ni_spec(client):
    job_id, r = post(client, png_bytes(), task="lanes", spec=None)
    assert r.status_code == 202
    wait_state(client, job_id, {"completed"})
    body = client.get(f"/v1/jobs/{job_id}/result").json()
    assert body["task"] == "lanes"
    assert all(ln["bands"] == [] for ln in body["lanes"])


def test_idempotencia_y_conflicto(client):
    data = png_bytes()
    job_id, first = post(client, data)
    assert first.status_code == 202
    _, again = post(client, data, job_id=job_id)
    assert again.status_code == 200 and again.json()["jobId"] == job_id
    _, other = post(client, png_bytes(seed=7), job_id=job_id)
    assert other.status_code == 409 and other.json()["code"] == "job_conflict"
    assert other.headers["content-type"].startswith("application/problem+json")


def test_413_imagen_grande(make_client):
    c = make_client(max_image_bytes=1000)
    job_id, r = post(c, png_bytes(size=5000))
    assert r.status_code == 413 and r.json()["code"] == "image_too_large"
    assert tmp_files(c) == []
    assert c.get(f"/v1/jobs/{job_id}").status_code == 404


def test_415_formato(client):
    _, r = post(client, b"esto no es una imagen", fmt="png")
    assert r.status_code == 415 and r.json()["code"] == "unsupported_media"
    _, r = post(client, png_bytes(), fmt="jpeg")  # declarado distinto del real
    assert r.status_code == 415
    _, r = post(client, png_bytes(), sha="0" * 64)
    assert r.status_code == 415
    assert tmp_files(client) == []


def test_422_spec_invalida(client):
    _, r = post(client, png_bytes(), spec=None)  # full sin spec
    assert r.status_code == 422 and r.json()["code"] == "invalid_spec"
    _, r = post(client, png_bytes(), spec={"bandThreshold": 2, "questionableThreshold": 0.5})
    assert r.status_code == 422
    _, r = post(client, png_bytes(), spec={**SPEC, "marker": {"name": "x", "unit": "bp",
                                                              "weights": [100, 0]}})
    assert r.status_code == 422
    r = client.post("/v1/jobs", data={"jobId": "no-uuid"})
    assert r.status_code == 422 and r.json()["code"] == "invalid_spec"
    assert tmp_files(client) == []


def test_404_y_not_ready(make_client):
    c = make_client(FakeEngine(step_delay=0.3))
    missing = "3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90"
    for url in (f"/v1/jobs/{missing}", f"/v1/jobs/{missing}/result"):
        assert c.get(url).json()["code"] == "job_not_found"
    assert c.delete(f"/v1/jobs/{missing}").status_code == 404
    job_id, _ = post(c, png_bytes())
    r = c.get(f"/v1/jobs/{job_id}/result")
    assert r.status_code == 409 and r.json()["code"] == "job_not_ready"
    c.delete(f"/v1/jobs/{job_id}")


def test_estado_con_etapa_progreso_y_retry_after(make_client):
    c = make_client(FakeEngine(step_delay=0.4))
    job_id, _ = post(c, png_bytes())
    st = wait_state(c, job_id, {"running"})
    r = c.get(f"/v1/jobs/{job_id}")
    assert r.headers["retry-after"].isdigit()
    assert r.json()["stage"] in ("preparing", "lanes", "bands", "molecular_weight")
    assert 0 <= r.json()["progress"] <= 1 and st["cancellable"] is True
    c.delete(f"/v1/jobs/{job_id}")


def test_un_trabajo_a_la_vez_en_orden(make_client):
    c = make_client(FakeEngine(step_delay=0.15))
    a, _ = post(c, png_bytes(1))
    b, _ = post(c, png_bytes(2))
    wait_state(c, a, {"running"})
    sb = c.get(f"/v1/jobs/{b}").json()
    assert sb["state"] == "queued" and sb["queuePosition"] >= 1
    assert c.get("/v1/health").json()["queue"]["running"] == 1
    wait_state(c, b, {"completed"})
    assert c.get(f"/v1/jobs/{a}").json()["state"] == "completed"
    assert c.get(f"/v1/jobs/{a}").json()["updatedAt"] <= c.get(f"/v1/jobs/{b}").json()["updatedAt"]


def test_cancelar_en_cola_y_en_ejecucion(make_client):
    c = make_client(FakeEngine(step_delay=0.3))
    a, _ = post(c, png_bytes(1))
    b, _ = post(c, png_bytes(2))
    wait_state(c, a, {"running"})
    rb = c.delete(f"/v1/jobs/{b}")  # en cola
    assert rb.json() == {"jobId": b, "state": "cancelled", "tempDataDeleted": True}
    ra = c.delete(f"/v1/jobs/{a}")  # en ejecución
    assert ra.json()["state"] == "cancelled"
    wait_idle(c)
    time.sleep(0.2)
    assert c.get(f"/v1/jobs/{a}").json()["state"] == "cancelled"
    assert tmp_files(c) == []
    assert c.get(f"/v1/jobs/{a}/result").json()["code"] == "job_not_ready"


def test_cancelacion_se_revisa_entre_etapas(make_client):
    seen = {"stages": []}
    gate = threading.Event()

    class Probe(Engine):
        name, version = "probe", "1"

        def analyze(self, image, spec, task, on_progress, is_cancelled):
            from gelscope_api.engine.base import JobCancelled
            for stage in ("preparing", "lanes", "bands"):
                if is_cancelled():
                    seen["cancelled_at"] = stage
                    raise JobCancelled
                seen["stages"].append(stage)
                on_progress(stage, 0.1)
                gate.wait(2)
            raise AssertionError("debió cancelarse")

    c = make_client(Probe())
    job_id, _ = post(c, png_bytes())
    wait_state(c, job_id, {"running"})
    c.delete(f"/v1/jobs/{job_id}")
    gate.set()
    wait_idle(c)
    time.sleep(0.2)
    assert seen["cancelled_at"] == "lanes" and tmp_files(c) == []


def test_fallo_del_motor(make_client):
    c = make_client(FakeEngine(fail=True))
    job_id, _ = post(c, png_bytes())
    st = wait_state(c, job_id, {"failed"})
    assert st["error"]["code"] == "model_error"
    assert c.get(f"/v1/jobs/{job_id}/result").status_code == 409
    time.sleep(0.1)
    assert tmp_files(c) == []


def test_expiracion_410_y_purga(make_client, clock):
    c = make_client()
    job_id, _ = post(c, png_bytes())
    wait_state(c, job_id, {"completed"})
    clock.t += 3601
    r = c.get(f"/v1/jobs/{job_id}/result")
    assert r.status_code == 410 and r.json()["code"] == "job_expired"
    assert c.get(f"/v1/jobs/{job_id}").json()["state"] == "expired"
    assert tmp_files(c) == []


def test_purga_periodica_expira_en_cola_y_huerfanos(make_client, clock):
    from gelscope_api.temp_store import purge_expired
    c = make_client(FakeEngine(step_delay=5))
    a, _ = post(c, png_bytes(1))
    b, _ = post(c, png_bytes(2))
    wait_state(c, a, {"running"})
    orphan = c.settings.tmp_dir / "orphan"
    orphan.mkdir()
    (orphan / "image.bin").write_bytes(b"x")
    clock.t += 3601
    n = purge_expired(c.app.state.repo, c.app.state.store, clock())
    assert n == 2
    assert c.get(f"/v1/jobs/{b}").json()["state"] == "expired"
    assert tmp_files(c) == []


def test_reanudacion_tras_reinicio(make_client, settings, clock):
    # Primer proceso: sin ciclo de vida, deja un trabajo "running" y otro "queued".
    from gelscope_api.config import Settings
    from gelscope_api.main import create_app
    s = Settings(**settings.__dict__)
    app1 = create_app(s, FakeEngine(), clock)
    repo, store = app1.state.repo, app1.state.store
    for jid, seed in (("11111111-1111-4111-8111-111111111111", 1),
                      ("22222222-2222-4222-8222-222222222222", 2)):
        data = png_bytes(seed)
        store.job_dir(jid).mkdir(parents=True)
        store.image_path(jid).write_bytes(data)
        repo.create(jid, "full", hashlib.sha256(data).hexdigest(), "png", 10, 10,
                    '{"bandThreshold":0.5,"questionableThreshold":0.7}', 3600)
    repo.claim_next()  # el primero queda running
    repo.close()
    # Segundo proceso: reinicio
    c = make_client()
    running, queued = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
    assert c.get(f"/v1/jobs/{running}").json()["state"] == "failed"
    wait_state(c, queued, {"completed"})
    assert not c.settings.tmp_dir.joinpath(running).exists()


def test_logs_no_incluyen_la_imagen(client):
    data = png_bytes(9, 4096)
    job_id, _ = post(client, data)
    wait_state(client, job_id, {"completed"})
    log = (client.settings.logs_dir / "gelscope-api.log").read_text(encoding="utf-8")
    assert job_id in log and "gel.png" not in log
