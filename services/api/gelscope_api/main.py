"""Aplicación FastAPI de Gelscope. Ejecutar con: uvicorn gelscope_api.main:create_app --factory."""
from __future__ import annotations

import logging
import time
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI

from .config import Settings
from .engine.base import Engine
from .engine.classic import ClassicEngine
from .engine.fake import FakeEngine
from .errors import install_error_handlers
from .jobs_repo import JobsRepo
from .logging_conf import setup_logging
from .routers import health, jobs
from .runner import JobRunner
from .temp_store import TempStore


def build_engine(settings: Settings) -> Engine:
    """Elige el motor: UNetEngine si MODEL_PATH existe; si no, ClassicEngine (por defecto)."""
    log = logging.getLogger("gelscope")
    if settings.engine == "fake":
        return FakeEngine()
    if settings.model_path and Path(settings.model_path).is_file():
        try:
            from .engine.unet import UNetEngine
            return UNetEngine(Path(settings.model_path))
        except Exception:  # noqa: BLE001 - sin torch o pesos inválidos: se usa el clásico
            log.exception("No se pudo cargar el modelo; se usa ClassicEngine")
    elif settings.model_path:
        log.warning("MODEL_PATH no existe (%s); se usa ClassicEngine", settings.model_path)
    return ClassicEngine()


def create_app(settings: Settings | None = None, engine: Engine | None = None,
               clock: Callable[[], float] = time.time) -> FastAPI:
    settings = settings or Settings.from_env()
    setup_logging(settings.logs_dir)
    repo = JobsRepo(settings.db_path, clock)
    store = TempStore(settings.tmp_dir)
    engine = engine or build_engine(settings)
    runner = JobRunner(repo, store, engine, clock, settings.purge_interval_seconds)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        runner.start()
        try:
            yield
        finally:
            await runner.stop()
            repo.close()

    app = FastAPI(title="Gelscope - API de análisis", version=settings.api_version,
                  lifespan=lifespan)
    app.state.settings, app.state.repo, app.state.store = settings, repo, store
    app.state.engine, app.state.runner, app.state.clock = engine, runner, clock
    install_error_handlers(app)
    app.include_router(health.router, prefix="/v1", tags=["Salud"])
    app.include_router(jobs.router, prefix="/v1", tags=["Trabajos"])
    return app
