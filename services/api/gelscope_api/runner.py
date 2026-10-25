"""Ejecutor de trabajos: uno a la vez, en orden de llegada (RF-07, RF-27)."""
from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Callable
from uuid import UUID

from .engine.base import Engine, EngineError, JobCancelled
from .errors import ModelError
from .jobs_repo import Job, JobsRepo
from .schemas import Spec
from .temp_store import TempStore, purge_expired

log = logging.getLogger("gelscope.runner")


def _extra(job_id: str) -> dict:
    return {"job_id": job_id}


class JobRunner:
    def __init__(self, repo: JobsRepo, store: TempStore, engine: Engine,
                 clock: Callable[[], float], purge_interval: float):
        self.repo, self.store, self.engine = repo, store, engine
        self.clock, self.purge_interval = clock, purge_interval
        self._wake: asyncio.Event | None = None
        self._tasks: list[asyncio.Task] = []
        self._inflight: asyncio.Future | None = None
        self._current: str | None = None

    # --- ciclo de vida -------------------------------------------------
    def recover(self) -> None:
        """Al iniciar: los running pasan a failed y se borran sus temporales (reanudación)."""
        err = ModelError("El servicio se reinició durante el análisis").problem()
        err.update(status=503, code="service_unavailable", title="Servicio reiniciado")
        for job_id in self.repo.fail_running(err):
            self.store.delete_job(job_id)
            log.warning("trabajo en ejecución marcado como failed tras reinicio",
                        extra=_extra(job_id))
        purge_expired(self.repo, self.store, self.clock())

    def start(self) -> None:
        self.recover()
        self._wake = asyncio.Event()
        self._tasks = [asyncio.create_task(self._loop()), asyncio.create_task(self._purge_loop())]
        self._wake.set()  # retoma los trabajos queued

    async def stop(self, timeout: float = 30.0) -> bool:
        """Detiene los bucles y espera al hilo del motor: se pide cancelar el trabajo en curso (el
        motor lo revisa entre etapas y mosaicos) para no cerrar la base con el hilo vivo.

        Devuelve True si el hilo terminó. Si no, el llamador NO debe cerrar la base: el hilo aún
        escribe progreso y estado (al reiniciar, `recover()` marca ese trabajo como failed)."""
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await t
        self._tasks = []
        fut, jid = self._inflight, self._current
        if fut is not None and not fut.done():
            if jid:
                with contextlib.suppress(Exception):
                    self.repo.apply_delete(jid, "cancelled")
            _, pending = await asyncio.wait({fut}, timeout=timeout)
            if pending:
                log.error("el motor no terminó en %.0f s al cerrar; no se cierra la base", timeout)
                return False
        return True

    def wake(self) -> None:
        if self._wake is not None:
            self._wake.set()

    # --- bucles ----------------------------------------------------------
    async def _loop(self) -> None:
        """Toma trabajos uno a uno. Un fallo transitorio (p. ej. `database is locked`) no mata el
        bucle: se registra, se marca como fallido lo que haya quedado en `running` y se reintenta
        con espera creciente (si no, la cola quedaría detenida con /health en ok)."""
        assert self._wake is not None
        delay = 1.0
        while True:
            try:
                job = self.repo.claim_next()
                if job is None:
                    self._wake.clear()
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(self._wake.wait(), timeout=1.0)
                else:
                    fut = asyncio.ensure_future(asyncio.to_thread(self.run_job, job))
                    self._inflight, self._current = fut, job.job_id
                    # shield: si se cancela el bucle (cierre), el hilo sigue y stop() lo espera
                    await asyncio.shield(fut)
                    self._inflight = self._current = None
                delay = 1.0
            except Exception:  # noqa: BLE001 - CancelledError no es Exception
                log.exception("fallo en el bucle del ejecutor; se reintenta en %.0f s", delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)
                await asyncio.to_thread(self._fail_stuck)

    def _fail_stuck(self) -> None:
        """Marca como failed lo que quedó en running tras un error del ejecutor (sin hilo vivo)."""
        try:
            err = ModelError("El análisis se interrumpió por un error interno").problem()
            for job_id in self.repo.fail_running(err):
                self.store.delete_job(job_id)
                log.warning("trabajo en ejecución marcado como failed", extra=_extra(job_id))
        except Exception:  # noqa: BLE001
            log.exception("no se pudo limpiar el trabajo interrumpido")

    @property
    def alive(self) -> bool:
        """El bucle principal sigue en marcha (para /v1/health)."""
        return bool(self._tasks) and not self._tasks[0].done()

    async def _purge_loop(self) -> None:
        while True:
            await asyncio.sleep(self.purge_interval)
            try:
                n = await asyncio.to_thread(purge_expired, self.repo, self.store, self.clock())
                if n:
                    log.info("purga periódica: %d trabajos expirados", n)
            except Exception:  # noqa: BLE001
                log.exception("fallo en la purga periódica")

    # --- ejecución (hilo) ------------------------------------------------
    def run_job(self, job: Job) -> None:
        """runJob: ejecuta las etapas y actualiza stage/progress."""
        jid = job.job_id
        log.info("inicio task=%s", job.task, extra=_extra(jid))
        try:
            spec = Spec.model_validate_json(job.spec_json) if job.spec_json else None
            result = self.engine.analyze(
                self.store.image_path(jid), spec, job.task,
                lambda stage, p: self.repo.set_progress(jid, stage, p),
                lambda: self.repo.is_cancel_requested(jid),
            )
            result = result.model_copy(update={"jobId": UUID(jid), "task": job.task})
            if self.repo.is_cancel_requested(jid):
                raise JobCancelled
            self.store.write_result(jid, result.model_dump_json())
            self.store.delete_image(jid)  # la imagen no sobrevive al ciclo (RF-27)
            self.repo.finish(jid, "completed")
            log.info("completado", extra=_extra(jid))
        except JobCancelled:
            self.repo.finish(jid, "cancelled")
            log.info("cancelado", extra=_extra(jid))
        except Exception as exc:  # noqa: BLE001
            log.exception("fallo del motor", extra=_extra(jid))
            detail = str(exc) if isinstance(exc, EngineError) else "Error interno del motor"
            self.repo.finish(jid, "failed", ModelError(detail, jid).problem())
        finally:
            current = self.repo.get(jid)
            if current is None or current.state != "completed":
                self.store.delete_job(jid)
