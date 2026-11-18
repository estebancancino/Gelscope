"""Temporales en tmp/<jobId>/ y purga (RF-27, RNF-SEG-02, RNF-SEG-03)."""
from __future__ import annotations

import hashlib
import shutil
import tempfile
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO

from .errors import ImageTooLarge
from .jobs_repo import Job, JobsRepo

CHUNK = 1024 * 1024
UPLOADS_DIRNAME = "_uploads"  # no es un UUID: nunca coincide con la carpeta de un trabajo
FORMAT_MAGIC = {
    "tiff": (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"),
    "png": (b"\x89PNG\r\n\x1a\n",),
    "jpeg": (b"\xff\xd8\xff",),
}


def detect_format(head: bytes) -> str | None:
    """Detecta el formato por firma; None si no es TIFF, PNG ni JPEG."""
    for fmt, magics in FORMAT_MAGIC.items():
        if any(head.startswith(m) for m in magics):
            return fmt
    return None


class UploadInProgress(Exception):
    """Ya hay una subida en curso con ese jobId."""


class TempStore:
    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)
        self._reserved: set[str] = set()
        self._lock = threading.Lock()
        # Starlette vuelca a disco las partes multipart de más de 1 MiB antes de llamar al
        # handler: se dirigen aquí (dentro de tmp/, RNF-SEG-02) y no al temporal del sistema.
        self.uploads_dir = root / UPLOADS_DIRNAME
        self.uploads_dir.mkdir(parents=True, exist_ok=True)

    def route_system_temp_here(self) -> None:
        """Dirige los temporales de Starlette a `uploads_dir`. Solo el proceso del servidor lo
        llama (borra lo que haya: al arrancar no hay subidas en curso)."""
        self.sweep_uploads(0)
        tempfile.tempdir = str(self.uploads_dir)

    def sweep_uploads(self, older_than_seconds: float) -> None:
        """Borra temporales multipart huérfanos (normalmente Starlette los cierra al terminar)."""
        if not self.uploads_dir.is_dir():
            return
        limit = time.time() - older_than_seconds
        for p in self.uploads_dir.iterdir():
            try:
                if p.is_file() and p.stat().st_mtime <= limit:
                    p.unlink()
            except OSError:  # en uso (Windows) o ya borrado: se reintenta en la próxima purga
                continue

    @contextmanager
    def reserve(self, job_id: str) -> Iterator[None]:
        """Reserva el jobId mientras se recibe y valida la subida: la purga de huérfanos no toca su
        carpeta y una segunda subida con el mismo jobId no puede pisar `image.bin`."""
        with self._lock:
            if job_id in self._reserved:
                raise UploadInProgress(job_id)
            self._reserved.add(job_id)
        try:
            yield
        finally:
            with self._lock:
                self._reserved.discard(job_id)

    def is_reserved(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._reserved

    def job_dir(self, job_id: str) -> Path:
        return self.root / job_id

    def image_path(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "image.bin"

    def result_path(self, job_id: str) -> Path:
        return self.job_dir(job_id) / "result.json"

    def save_upload(self, job_id: str, src: BinaryIO, max_bytes: int) -> tuple[str, str | None]:
        """Guarda la imagen por bloques; devuelve (sha256, formato detectado).

        Lanza ImageTooLarge (413) y borra lo escrito si supera *max_bytes* (RF-06).
        """
        self.job_dir(job_id).mkdir(parents=True, exist_ok=True)
        digest, total, head = hashlib.sha256(), 0, b""
        try:
            with open(self.image_path(job_id), "wb") as out:
                while chunk := src.read(CHUNK):
                    total += len(chunk)
                    if total > max_bytes:
                        raise ImageTooLarge(f"El máximo es {max_bytes} bytes", job_id)
                    if len(head) < 16:
                        head = (head + chunk)[:16]
                    digest.update(chunk)
                    out.write(chunk)
        except BaseException:
            self.delete_job(job_id)
            raise
        return digest.hexdigest(), detect_format(head)

    def delete_image(self, job_id: str) -> None:
        self.image_path(job_id).unlink(missing_ok=True)

    def write_result(self, job_id: str, payload: str) -> None:
        self.result_path(job_id).write_text(payload, encoding="utf-8")

    def read_result(self, job_id: str) -> str:
        return self.result_path(job_id).read_text(encoding="utf-8")

    def delete_job(self, job_id: str) -> bool:
        """Borra imagen y artefactos. True si la carpeta ya no existe."""
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)
        return not self.job_dir(job_id).exists()

    def job_dirs(self) -> list[str]:
        return [p.name for p in self.root.iterdir() if p.is_dir() and p.name != UPLOADS_DIRNAME]


def purge_job(repo: JobsRepo, store: TempStore, job_id: str, target: str = "cancelled") -> Job:
    """purgeJob: cancela/expira el trabajo y borra sus temporales (RF-27)."""
    job = repo.apply_delete(job_id, target)
    store.delete_job(job_id)
    return job


def purge_expired(repo: JobsRepo, store: TempStore, now: float,
                  retain_seconds: int = 86400, orphan_grace_seconds: float = 0) -> int:
    """purgeExpired: expira trabajos vencidos y barre carpetas huérfanas (RNF-SEG-02).

    Una carpeta sin fila puede ser una subida en curso: se respeta si está reservada en este
    proceso o, con `orphan_grace_seconds` (p. ej. desde el CLI, otro proceso), si se modificó hace
    menos de ese tiempo.
    """
    n = 0
    for job in repo.list_expired(now):
        purge_job(repo, store, job.job_id, "expired")
        n += 1
    for name in store.job_dirs():
        if store.is_reserved(name):
            continue
        job = repo.get(name)
        if job is None or job.data_deleted:
            if job is None and orphan_grace_seconds > 0:
                try:
                    if time.time() - store.job_dir(name).stat().st_mtime < orphan_grace_seconds:
                        continue
                except OSError:
                    continue
            store.delete_job(name)
    store.sweep_uploads(max(orphan_grace_seconds, 3600))
    repo.forget_before(now - retain_seconds)
    return n
