"""Endpoints de trabajos: POST/GET/DELETE /v1/jobs, GET /v1/jobs/{jobId}/result."""
from __future__ import annotations

import json
import logging
import sqlite3
from uuid import UUID

from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from ..engine.base import EngineError
from ..engine.imageio import ImageTooBigError, probe_image
from ..errors import (
    ImageTooLarge,
    InvalidSpec,
    JobConflict,
    JobExpired,
    JobNotFound,
    JobNotReady,
    ServiceUnavailable,
    UnsupportedMedia,
)
from ..jobs_repo import Job, iso
from ..schemas import JobMetadata, Spec
from ..temp_store import UploadInProgress, purge_job

router = APIRouter()
log = logging.getLogger("gelscope.jobs")


def _accepted(repo, job: Job) -> dict:
    return {"jobId": job.job_id, "state": job.state,
            "queuePosition": repo.queue_position(job), "expiresAt": iso(job.expires_epoch)}


def _load(request: Request, job_id: str) -> Job:
    """Carga el trabajo; si ya venció lo expira al momento (RF-27)."""
    st = request.app.state
    try:
        job_id = str(UUID(job_id))  # normaliza mayúsculas, llaves y guiones
    except ValueError:
        raise JobNotFound("No existe un trabajo con ese identificador") from None
    job = st.repo.get(job_id)
    if job is None:
        raise JobNotFound(job_id=job_id)
    if not job.data_deleted and st.clock() >= job.expires_epoch:
        job = purge_job(st.repo, st.store, job_id, "expired")
    return job


@router.post("/jobs")
async def submit_job(
    request: Request,
    jobId: str = Form(),
    task: str = Form(),
    metadata: str = Form(),
    image: UploadFile = File(),
    spec: str | None = Form(default=None),
):
    """submitJob (RF-06, RNF-DIS-02): idempotente por jobId."""
    st = request.app.state
    try:
        parsed_id = UUID(jobId)  # forma canónica: un mismo UUID es siempre el mismo trabajo
    except ValueError:
        raise InvalidSpec("jobId debe ser un UUID") from None
    if parsed_id.version != 4:  # sin autenticación el id es la única barrera: debe ser aleatorio
        raise InvalidSpec("jobId debe ser un UUID v4")
    jobId = str(parsed_id)
    if task not in ("lanes", "full"):
        raise InvalidSpec("task debe ser 'lanes' o 'full'", jobId)
    try:
        meta = JobMetadata.model_validate_json(metadata)
        parsed_spec = Spec.model_validate_json(spec) if spec else None
    except (ValidationError, json.JSONDecodeError) as exc:
        raise InvalidSpec(_short(exc), jobId) from None
    if task == "full" and parsed_spec is None:
        raise InvalidSpec("spec es obligatoria con task = full", jobId)
    if parsed_spec is not None:
        _check_spec(parsed_spec, meta, jobId)

    existing = st.repo.get(jobId)
    if existing is not None:
        return _idempotent(st, existing, meta)

    if st.engine is None or not st.engine.loaded:
        raise ServiceUnavailable("El modelo no está cargado", jobId, retry_after=30)
    pending, _ = st.repo.counts()
    if pending >= st.settings.max_pending:
        raise ServiceUnavailable("La cola está llena", jobId, retry_after=30)

    try:
        # `reserve` es un administrador de contexto: UploadInProgress se lanza al entrar
        with st.store.reserve(jobId):
            return await _receive_and_create(st, jobId, task, meta, parsed_spec, image)
    except UploadInProgress:
        # el reintento del cliente (mismo jobId) recibe el 200 idempotente al terminar la primera
        raise ServiceUnavailable("Hay otra subida en curso con el mismo jobId", jobId,
                                 retry_after=1) from None


async def _receive_and_create(st, jobId: str, task: str, meta: JobMetadata,
                              parsed_spec: Spec | None, image: UploadFile):
    """Recibe la imagen, la valida y crea el trabajo (con el jobId reservado en el TempStore)."""
    sha, detected = await run_in_threadpool(
        st.store.save_upload, jobId, image.file, st.settings.max_image_bytes)
    if detected is None or detected != meta.format:
        st.store.delete_job(jobId)
        raise UnsupportedMedia(
            "El archivo no es TIFF, PNG o JPEG, o no coincide con metadata.format", jobId)
    if sha != meta.imageSha256:
        st.store.delete_job(jobId)
        raise UnsupportedMedia("El SHA-256 de la imagen no coincide con metadata.imageSha256",
                               jobId)
    try:
        header = await run_in_threadpool(probe_image, st.store.image_path(jobId))
    except ImageTooBigError as exc:
        st.store.delete_job(jobId)
        raise ImageTooLarge(f"La imagen es demasiado grande: {exc}", jobId) from None
    except EngineError as exc:
        st.store.delete_job(jobId)
        log.warning("imagen ilegible: %r", exc.__cause__ or exc, extra={"job_id": jobId})
        raise UnsupportedMedia("La imagen está dañada o es ilegible", jobId) from None
    width, height = header.width, header.height
    if width * height > st.settings.max_image_pixels:
        st.store.delete_job(jobId)
        raise ImageTooLarge(
            f"La imagen tiene {width}×{height} px; el máximo es {st.settings.max_image_pixels} "
            "píxeles", jobId)
    if header.decoded_bytes > st.settings.max_decoded_bytes:
        st.store.delete_job(jobId)
        raise ImageTooLarge(
            f"La imagen ocuparía {header.decoded_bytes // 1_000_000} MB decodificada; el máximo "
            f"es {st.settings.max_decoded_bytes // 1_000_000} MB (px × canales × bytes)", jobId)
    if (width, height) != (meta.width, meta.height):
        st.store.delete_job(jobId)
        raise UnsupportedMedia(
            f"Las dimensiones declaradas ({meta.width}×{meta.height}) no coinciden con la "
            f"imagen ({width}×{height})", jobId)
    try:
        job = st.repo.create(jobId, task, sha, detected, meta.width, meta.height,
                             parsed_spec.model_dump_json() if parsed_spec else None,
                             st.settings.job_ttl_seconds)
    except sqlite3.IntegrityError:  # carrera entre dos reintentos simultáneos
        return _idempotent(st, st.repo.get(jobId), meta)
    log.info("trabajo aceptado task=%s", task, extra={"job_id": jobId})
    st.runner.wake()
    return JSONResponse(_accepted(st.repo, job), status_code=202,
                        headers={"Location": f"/v1/jobs/{jobId}"})


def _idempotent(st, existing: Job, meta: JobMetadata) -> JSONResponse:
    if existing.image_sha256 != meta.imageSha256:
        raise JobConflict("El jobId ya existe con una imagen distinta", existing.job_id)
    return JSONResponse(_accepted(st.repo, existing), status_code=200,
                        headers={"Location": f"/v1/jobs/{existing.job_id}"})


def _check_spec(spec: Spec, meta: JobMetadata, job_id: str) -> None:
    """Validación semántica de la spec contra la imagen declarada (422 invalid_spec)."""
    for name, box in (("crop", spec.crop), ("noiseZone", spec.noiseZone)):
        if box is not None and (box.x + box.width > meta.width or box.y + box.height > meta.height):
            raise InvalidSpec(
                f"{name} queda fuera de la imagen ({meta.width}×{meta.height} px)", job_id)
    seps = spec.laneSeparatorsX
    bad_seps = seps is not None and (
        len(set(seps)) != len(seps) or any(not 0 < s < meta.width for s in seps))
    if bad_seps:
        raise InvalidSpec("laneSeparatorsX debe tener valores únicos dentro de la imagen", job_id)
    if spec.lanes is not None and len({ln.index for ln in spec.lanes}) != len(spec.lanes):
        raise InvalidSpec("lanes tiene índices de carril repetidos", job_id)


def _short(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        e = exc.errors()[0]
        return f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}"
    return "JSON no válido"


@router.get("/jobs/{job_id}")
def get_job_status(request: Request, job_id: str):
    """getJobStatus (RF-07): estado, etapa y progreso; Retry-After sugerido."""
    st = request.app.state
    job = _load(request, job_id)
    body = {
        "jobId": job.job_id, "task": job.task, "state": job.state, "stage": job.stage,
        "progress": job.progress, "cancellable": job.state in ("queued", "running"),
        "createdAt": iso(job.created_epoch), "updatedAt": iso(job.updated_epoch),
        "expiresAt": iso(job.expires_epoch),
    }
    if job.state == "queued":
        body["queuePosition"] = st.repo.queue_position(job)
    elif job.state == "running":
        body["queuePosition"] = 0
    if job.error:
        body["error"] = job.error
    retry = 0 if job.state not in ("queued", "running") else (2 if job.state == "running" else 5)
    return JSONResponse(body, headers={"Retry-After": str(retry)})


@router.get("/jobs/{job_id}/result")
def get_job_result(request: Request, job_id: str):
    """getJobResult (RF-08 a RF-15)."""
    st = request.app.state
    job = _load(request, job_id)
    if job.state == "expired" or (job.state == "completed" and job.data_deleted):
        raise JobExpired("El resultado ya fue eliminado", job.job_id)
    if job.state != "completed":
        raise JobNotReady(f"El trabajo está en estado {job.state}", job.job_id)
    try:
        payload = st.store.read_result(job.job_id)  # id canónico (no el texto crudo de la URL)
    except FileNotFoundError:
        raise JobExpired("El resultado ya fue eliminado", job.job_id) from None
    return JSONResponse(json.loads(payload))


@router.delete("/jobs/{job_id}")
def cancel_job(request: Request, job_id: str):
    """cancelJob (RF-07, RF-27): idempotente; borra imagen y artefactos."""
    st = request.app.state
    job_id = _load(request, job_id).job_id  # id canónico
    job = purge_job(st.repo, st.store, job_id, "cancelled")
    deleted = not st.store.job_dir(job_id).exists()
    log.info("trabajo eliminado state=%s", job.state, extra={"job_id": job_id})
    return {"jobId": job_id, "state": job.state, "tempDataDeleted": deleted}
