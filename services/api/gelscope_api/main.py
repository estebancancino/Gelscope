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


def select_engine(settings: Settings) -> tuple[Engine, str | None]:
    """Elige el motor y, si MODEL_PATH está definido pero no se pudo usar, el motivo.

    UNetEngine si MODEL_PATH carga; si no, ClassicEngine. El motivo alimenta el estado
    `degraded` de /v1/health: el motor clásico no sirve con fotos reales (VERIFICACION §8.2).
    """
    log = logging.getLogger("gelscope")
    if settings.engine == "fake":
        return FakeEngine(), None
    issue = None
    if settings.model_path and Path(settings.model_path).is_file():
        try:
            from .engine.unet import UNetEngine
            return UNetEngine(Path(settings.model_path), sha256=settings.model_sha256,
                              allow_unsafe=settings.model_allow_unsafe), None
        except Exception as exc:  # noqa: BLE001 - sin torch o pesos inválidos: se usa el clásico
            log.exception("No se pudo cargar el modelo; se usa ClassicEngine")
            # /health es público: solo tipo y primera línea acotada; el detalle va al registro
            first = (str(exc).splitlines() or [""])[0][:150]
            issue = (f"No se pudo cargar el modelo ({type(exc).__name__}: {first}); "
                     "se usa el motor clásico")
    elif settings.model_path:
        log.warning("MODEL_PATH no existe (%s); se usa ClassicEngine", settings.model_path)
        issue = "MODEL_PATH no existe; se usa el motor clásico"
    return ClassicEngine(), issue


def build_engine(settings: Settings) -> Engine:
    return select_engine(settings)[0]


def create_app(settings: Settings | None = None, engine: Engine | None = None,
               clock: Callable[[], float] = time.time) -> FastAPI:
    settings = settings or Settings.from_env()
    setup_logging(settings.logs_dir)
    repo = JobsRepo(settings.db_path, clock)
    store = TempStore(settings.tmp_dir)
    store.route_system_temp_here()  # RNF-SEG-02: ni los multipart grandes salen de tmp/
    engine_issue = None
    if engine is None:
        engine, engine_issue = select_engine(settings)
    runner = JobRunner(repo, store, engine, clock, settings.purge_interval_seconds)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        runner.start()
        try:
            yield
        finally:
            if await runner.stop():
                repo.close()  # con el hilo del motor aún vivo la base se deja abierta (D-85)

    app = FastAPI(title="Gelscope - API de análisis", version=settings.api_version,
                  lifespan=lifespan)
    app.state.settings, app.state.repo, app.state.store = settings, repo, store
    app.state.engine, app.state.runner, app.state.clock = engine, runner, clock
    app.state.engine_issue = engine_issue
    install_error_handlers(app)
    app.include_router(health.router, prefix="/v1", tags=["Salud"])
    app.include_router(jobs.router, prefix="/v1", tags=["Trabajos"])
    return app
