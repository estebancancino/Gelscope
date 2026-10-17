"""Interfaz del motor de inferencia (M2)."""
from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable
from pathlib import Path

from ..schemas import AnalysisResult, Spec


class JobCancelled(Exception):  # noqa: N818
    """El motor detectó la bandera de cancelación (RF-07)."""


class EngineError(Exception):
    """Fallo de inferencia; la API lo informa como model_error."""


class Engine(ABC):
    name: str = "engine"
    version: str = "0"
    loaded: bool = True

    @abstractmethod
    def analyze(
        self,
        image: Path,
        spec: Spec | None,
        task: str,
        on_progress: Callable[[str, float], None],
        is_cancelled: Callable[[], bool],
    ) -> AnalysisResult:
        """Analiza la imagen en *image*. Debe llamar a on_progress(stage, 0..1) y revisar
        is_cancelled() entre etapas y mosaicos, lanzando JobCancelled.

        Los campos jobId y task del resultado los completa el ejecutor.
        """
