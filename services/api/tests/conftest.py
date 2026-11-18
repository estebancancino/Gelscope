import hashlib
import json
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from gelscope_api.config import Settings
from gelscope_api.engine.fake import FakeEngine
from gelscope_api.main import create_app

SPEC = {"bandThreshold": 0.5, "questionableThreshold": 0.7}


class Clock:
    def __init__(self):
        self.t = time.time()

    def __call__(self):
        return self.t


def png_bytes(seed: int = 0, size: int | None = None, width: int = 100, height: int = 80) -> bytes:
    """PNG real (ruido sembrado, distinto por *seed*) de width×height px; *size* se ignora."""
    import io

    import numpy as np
    from PIL import Image
    rng = np.random.default_rng(seed)
    buf = io.BytesIO()
    Image.fromarray(rng.integers(0, 256, (height, width, 3), dtype=np.uint8)).save(buf, "PNG")
    return buf.getvalue()


def form(data: bytes, job_id: str | None = None, task: str = "full", spec: dict | None = SPEC,
         fmt: str = "png", sha: str | None = None):
    job_id = job_id or str(uuid.uuid4())
    meta = {"imageSha256": sha or hashlib.sha256(data).hexdigest(), "format": fmt,
            "width": 100, "height": 80, "clientVersion": "0.1.0"}
    fields = {"jobId": job_id, "task": task, "metadata": json.dumps(meta)}
    if spec is not None:
        fields["spec"] = json.dumps(spec)
    return job_id, {"data": fields, "files": {"image": ("gel.png", data, "image/png")}}


def wait_state(client, job_id, states, timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        r = client.get(f"/v1/jobs/{job_id}")
        if r.json()["state"] in states:
            return r.json()
        time.sleep(0.03)
    raise AssertionError(f"timeout esperando {states}: {r.json()}")


def wait_idle(client, timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        h = client.get("/v1/health").json()
        if h["queue"] == {"pending": 0, "running": 0}:
            return
        time.sleep(0.03)
    raise AssertionError("la cola no quedó libre")


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def settings(tmp_path):
    return Settings(home=tmp_path / "home", purge_interval_seconds=3600)


@pytest.fixture
def make_client(settings, clock):
    """Fábrica de clientes con ciclo de vida completo (lifespan)."""
    opened = []

    def _make(engine=None, **overrides):
        s = Settings(**{**settings.__dict__, **overrides})
        client = TestClient(create_app(s, engine or FakeEngine(), clock))
        client.__enter__()
        opened.append(client)
        client.settings = s
        return client

    yield _make
    for c in reversed(opened):
        c.__exit__(None, None, None)


@pytest.fixture
def client(make_client):
    return make_client()


def tmp_files(client):
    """Archivos y carpetas de trabajos en tmp/ (sin la carpeta de multipart `_uploads`)."""
    uploads = client.settings.tmp_dir / "_uploads"
    return [p for p in client.settings.tmp_dir.rglob("*") if p != uploads and uploads not in p.parents]
