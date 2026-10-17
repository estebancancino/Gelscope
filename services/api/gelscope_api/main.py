"""Aplicación FastAPI de Gelscope. Ejecutar con: uvicorn gelscope_api.main:create_app --factory."""
from __future__ import annotations

import time
from collections.abc import Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .config import Settings
from .engine.base import Engine
from .engine.fake import FakeEngine
from .errors import install_error_handlers
from .jobs_repo import JobsRepo
from .logging_conf import setup_logging
from .routers import health, jobs
from .runner import JobRunner
from .temp_store import TempStore


def build_engine(settings: Settings) -> Engine:
    # Fase 1: solo el motor falso. ClassicEngine/UNetEngine llegan en la fase 2.
    return FakeEngine()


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
