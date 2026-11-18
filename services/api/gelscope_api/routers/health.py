"""GET /v1/health (RNF-DIS-02)."""
from __future__ import annotations

from fastapi import APIRouter, Request

from ..errors import ServiceUnavailable

router = APIRouter()


@router.get("/health")
def check_health(request: Request) -> dict:
    st = request.app.state
    engine = st.engine
    if engine is None or not engine.loaded:
        raise ServiceUnavailable("El modelo no está cargado", retry_after=30)
    pending, running = st.repo.counts()
    issue = getattr(st, "engine_issue", None)
    runner = getattr(st, "runner", None)
    if runner is not None and not runner.alive:
        issue = "El ejecutor de trabajos no está activo; los análisis no avanzan"
    body = {
        "status": "degraded" if issue else "ok",
        "apiVersion": st.settings.api_version,
        "model": {"name": engine.name, "version": engine.version, "loaded": engine.loaded},
        "acceptedFormats": ["image/tiff", "image/png", "image/jpeg"],
        "limits": {"maxImageBytes": st.settings.max_image_bytes,
                   "jobTtlSeconds": st.settings.job_ttl_seconds},
        "queue": {"pending": pending, "running": running},
    }
    if issue:
        body["warning"] = issue
    return body
