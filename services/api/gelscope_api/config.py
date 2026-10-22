"""Configuración por variables de entorno (límites y rutas configurables)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    home: Path = Path("var")
    max_image_bytes: int = 52_428_800  # 50 MiB
    max_image_pixels: int = 100_000_000  # tope de píxeles: protege la RAM (RNF-SEG)
    max_decoded_bytes: int = 400_000_000  # arreglo decodificado: px × canales × bytes
    job_ttl_seconds: int = 3600  # RNF-SEG-02: máximo 1 hora
    purge_interval_seconds: int = 300
    max_pending: int = 50
    engine: str = "auto"
    model_path: str | None = None
    model_sha256: str | None = None  # si se define, se verifica antes de cargar los pesos
    model_allow_unsafe: bool = False  # permite pickle completo (ejecuta código del archivo)
    api_version: str = "1.0.0"

    @classmethod
    def from_env(cls) -> Settings:
        e = os.environ
        return cls(
            home=Path(e.get("GELSCOPE_HOME", "var")),
            max_image_bytes=int(e.get("MAX_IMAGE_BYTES", 52_428_800)),
            max_image_pixels=int(e.get("MAX_IMAGE_PIXELS", 100_000_000)),
            max_decoded_bytes=int(e.get("MAX_DECODED_BYTES", 400_000_000)),
            job_ttl_seconds=min(int(e.get("JOB_TTL_SECONDS", 3600)), 3600),
            purge_interval_seconds=int(e.get("PURGE_INTERVAL_SECONDS", 300)),
            max_pending=int(e.get("MAX_PENDING_JOBS", 50)),
            engine=e.get("GELSCOPE_ENGINE", "auto"),
            model_path=e.get("MODEL_PATH") or None,
            model_sha256=(e.get("MODEL_SHA256") or "").strip().lower() or None,
            model_allow_unsafe=e.get("MODEL_ALLOW_UNSAFE_PICKLE", "") == "1",
        )

    @property
    def db_path(self) -> Path:
        return self.home / "jobs.db"

    @property
    def tmp_dir(self) -> Path:
        return self.home / "tmp"

    @property
    def logs_dir(self) -> Path:
        return self.home / "logs"
