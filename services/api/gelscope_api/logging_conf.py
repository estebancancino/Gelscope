"""Logs en archivo con rotación. Nunca incluye la imagen ni su contenido (RNF-MAN-02)."""
from __future__ import annotations

import logging
from datetime import datetime
from logging.handlers import RotatingFileHandler
from pathlib import Path

_MARK = "_gelscope_handler"


class _JobFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "job_id"):
            record.job_id = "-"
        return True


class _IsoFormatter(logging.Formatter):
    """Fecha ISO 8601 con zona horaria (convención del proyecto)."""

    def formatTime(self, record: logging.LogRecord, datefmt: str | None = None) -> str:  # noqa: N802
        when = datetime.fromtimestamp(record.created).astimezone()
        return when.isoformat(timespec="milliseconds")


def setup_logging(logs_dir: Path, level: int = logging.INFO) -> logging.Logger:
    logs_dir.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("gelscope")
    for h in list(logger.handlers):
        if getattr(h, _MARK, False):
            logger.removeHandler(h)
            h.close()
    handler = RotatingFileHandler(logs_dir / "gelscope-api.log", maxBytes=5_000_000,
                                  backupCount=5, encoding="utf-8")
    setattr(handler, _MARK, True)
    handler.addFilter(_JobFilter())
    handler.setFormatter(_IsoFormatter(
        "%(asctime)s %(levelname)s %(name)s job=%(job_id)s %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(level)
    return logger
