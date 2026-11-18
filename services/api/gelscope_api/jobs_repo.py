"""Cola persistente en SQLite (jobs.db). Solo metadatos: nunca imagen ni resultado (RF-27)."""
from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

ACTIVE = ("queued", "running")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    seq              INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id           TEXT NOT NULL UNIQUE,
    task             TEXT NOT NULL,
    state            TEXT NOT NULL,
    stage            TEXT,
    progress         REAL NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    data_deleted     INTEGER NOT NULL DEFAULT 0,
    image_sha256     TEXT NOT NULL,
    image_format     TEXT NOT NULL,
    width            INTEGER NOT NULL,
    height           INTEGER NOT NULL,
    spec_json        TEXT,
    error_json       TEXT,
    created_epoch    REAL NOT NULL,
    updated_epoch    REAL NOT NULL,
    expires_epoch    REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_jobs_state ON jobs(state);
CREATE INDEX IF NOT EXISTS ix_jobs_expires ON jobs(expires_epoch);
"""


def iso(epoch: float) -> str:
    """Fecha ISO 8601 con zona horaria local."""
    return datetime.fromtimestamp(epoch).astimezone().isoformat(timespec="seconds")


@dataclass(frozen=True)
class Job:
    seq: int
    job_id: str
    task: str
    state: str
    stage: str | None
    progress: float
    cancel_requested: bool
    data_deleted: bool
    image_sha256: str
    image_format: str
    width: int
    height: int
    spec_json: str | None
    error: dict | None
    created_epoch: float
    updated_epoch: float
    expires_epoch: float


class JobsRepo:
    def __init__(self, db_path: Path, clock: Callable[[], float]):
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self._clock = clock
        self._lock = threading.RLock()
        self._db = sqlite3.connect(db_path, check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(_SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    @staticmethod
    def _job(row: sqlite3.Row) -> Job:
        return Job(
            seq=row["seq"], job_id=row["job_id"], task=row["task"], state=row["state"],
            stage=row["stage"], progress=row["progress"],
            cancel_requested=bool(row["cancel_requested"]),
            data_deleted=bool(row["data_deleted"]), image_sha256=row["image_sha256"],
            image_format=row["image_format"], width=row["width"], height=row["height"],
            spec_json=row["spec_json"],
            error=json.loads(row["error_json"]) if row["error_json"] else None,
            created_epoch=row["created_epoch"], updated_epoch=row["updated_epoch"],
            expires_epoch=row["expires_epoch"],
        )

    def create(self, job_id: str, task: str, sha256: str, fmt: str, width: int, height: int,
               spec_json: str | None, ttl: int) -> Job:
        """Encola un trabajo. Lanza sqlite3.IntegrityError si el jobId ya existe."""
        now = self._clock()
        with self._lock:
            self._db.execute(
                "INSERT INTO jobs (job_id, task, state, image_sha256, image_format, width, height,"
                " spec_json, created_epoch, updated_epoch, expires_epoch)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (job_id, task, "queued", sha256, fmt, width, height, spec_json, now, now,
                 now + ttl),
            )
        return self.get(job_id)  # type: ignore[return-value]

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            row = self._db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone()
        return self._job(row) if row else None

    def queue_position(self, job: Job) -> int:
        """0 si no está en cola; si no, trabajos por delante (incluye el que se ejecuta)."""
        if job.state != "queued":
            return 0
        with self._lock:
            ahead = self._db.execute(
                "SELECT COUNT(*) FROM jobs WHERE state='queued' AND seq<?", (job.seq,)
            ).fetchone()[0]
            running = self._db.execute(
                "SELECT COUNT(*) FROM jobs WHERE state='running'").fetchone()[0]
        return ahead + running

    def counts(self) -> tuple[int, int]:
        """(en cola, en ejecución)."""
        with self._lock:
            p = self._db.execute("SELECT COUNT(*) FROM jobs WHERE state='queued'").fetchone()[0]
            r = self._db.execute("SELECT COUNT(*) FROM jobs WHERE state='running'").fetchone()[0]
        return p, r

    def list_jobs(self, limit: int = 50) -> list[Job]:
        with self._lock:
            rows = self._db.execute(
                "SELECT * FROM jobs ORDER BY seq DESC LIMIT ?", (limit,)).fetchall()
        return [self._job(r) for r in rows]

    def claim_next(self) -> Job | None:
        """Toma el trabajo en cola más antiguo y lo pasa a running (uno a la vez)."""
        with self._lock:
            if self._db.execute("SELECT 1 FROM jobs WHERE state='running'").fetchone():
                return None
            row = self._db.execute(
                "SELECT job_id FROM jobs WHERE state='queued' ORDER BY seq LIMIT 1").fetchone()
            if not row:
                return None
            self._db.execute(
                "UPDATE jobs SET state='running', stage='preparing', progress=0, updated_epoch=?"
                " WHERE job_id=? AND state='queued'", (self._clock(), row["job_id"]))
        return self.get(row["job_id"])

    def set_progress(self, job_id: str, stage: str, progress: float) -> None:
        with self._lock:
            self._db.execute(
                "UPDATE jobs SET stage=?, progress=?, updated_epoch=?"
                " WHERE job_id=? AND state='running'",
                (stage, max(0.0, min(1.0, progress)), self._clock(), job_id))

    def is_cancel_requested(self, job_id: str) -> bool:
        with self._lock:
            row = self._db.execute(
                "SELECT cancel_requested, state FROM jobs WHERE job_id=?", (job_id,)).fetchone()
        return bool(row and (row["cancel_requested"] or row["state"] != "running"))

    def finish(self, job_id: str, state: str, error: dict | None = None) -> bool:
        """Cierra un trabajo en ejecución. No hace nada si ya fue cancelado o expirado."""
        with self._lock:
            cur = self._db.execute(
                "UPDATE jobs SET state=?, stage=NULL,"
                " progress=CASE WHEN ?='completed' THEN 1 ELSE progress END,"
                " error_json=?, updated_epoch=? WHERE job_id=? AND state='running'",
                (state, state, json.dumps(error) if error else None, self._clock(), job_id))
            return cur.rowcount == 1

    def apply_delete(self, job_id: str, target: str) -> Job:
        """Cancela (target='cancelled') o expira (target='expired') y marca datos borrados.

        En cola o ejecución pasa a *target*; un completado solo cambia si target='expired'.
        Lanza KeyError si el trabajo no existe.
        """
        with self._lock:
            job = self.get(job_id)
            if job is None:
                raise KeyError(job_id)
            state = job.state
            if state in ACTIVE or (state == "completed" and target == "expired"):
                state = target
            cancel = 1 if (job.state in ACTIVE or job.cancel_requested) else 0
            self._db.execute(
                "UPDATE jobs SET state=?, stage=NULL, cancel_requested=?, data_deleted=1,"
                " updated_epoch=? WHERE job_id=?", (state, cancel, self._clock(), job_id))
        return self.get(job_id)  # type: ignore[return-value]

    def list_expired(self, now: float) -> list[Job]:
        with self._lock:
            rows = self._db.execute(
                "SELECT * FROM jobs WHERE expires_epoch<=? AND data_deleted=0", (now,)).fetchall()
        return [self._job(r) for r in rows]

    def fail_running(self, error: dict) -> list[str]:
        """Al iniciar: marca como failed los trabajos que quedaron running."""
        with self._lock:
            ids = [r["job_id"] for r in self._db.execute(
                "SELECT job_id FROM jobs WHERE state='running'")]
            self._db.execute(
                "UPDATE jobs SET state='failed', stage=NULL, data_deleted=1, error_json=?,"
                " updated_epoch=? WHERE state='running'", (json.dumps(error), self._clock()))
        return ids

    def forget_before(self, epoch: float) -> int:
        """Elimina filas ya sin datos y vencidas hace tiempo (conserva 410 vs 404 un rato)."""
        with self._lock:
            cur = self._db.execute(
                "DELETE FROM jobs WHERE data_deleted=1 AND expires_epoch<?", (epoch,))
            return cur.rowcount
