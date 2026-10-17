"""Temporales en tmp/<jobId>/ y purga (RF-27, RNF-SEG-02, RNF-SEG-03)."""
from __future__ import annotations

import hashlib
import shutil
from pathlib import Path
from typing import BinaryIO

from .errors import ImageTooLarge
from .jobs_repo import Job, JobsRepo

CHUNK = 1024 * 1024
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


class TempStore:
    def __init__(self, root: Path):
        self.root = root
        root.mkdir(parents=True, exist_ok=True)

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
        return [p.name for p in self.root.iterdir() if p.is_dir()]


def purge_job(repo: JobsRepo, store: TempStore, job_id: str, target: str = "cancelled") -> Job:
    """purgeJob: cancela/expira el trabajo y borra sus temporales (RF-27)."""
    job = repo.apply_delete(job_id, target)
    store.delete_job(job_id)
    return job


def purge_expired(repo: JobsRepo, store: TempStore, now: float,
                  retain_seconds: int = 86400) -> int:
    """purgeExpired: expira trabajos vencidos y barre carpetas huérfanas (RNF-SEG-02)."""
    n = 0
    for job in repo.list_expired(now):
        purge_job(repo, store, job.job_id, "expired")
        n += 1
    for name in store.job_dirs():
        job = repo.get(name)
        if job is None or job.data_deleted:
            store.delete_job(name)
    repo.forget_before(now - retain_seconds)
    return n
