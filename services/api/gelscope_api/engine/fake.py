"""Motor falso de la fase 1: devuelve un resultado fijo (ejemplo de openapi.yaml)."""
from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path
from uuid import UUID

from ..schemas import AnalysisResult, Spec
from .base import Engine, EngineError, JobCancelled

_STAGES = ("preparing", "lanes", "bands", "molecular_weight")

_FIXED = {
    "jobId": str(UUID(int=0)),
    "task": "full",
    "model": {"name": "gelscope-fake", "version": "0.0.1"},
    "image": {"width": 1600, "height": 1200},
    "appliedSpec": {"bandThreshold": 0.5, "questionableThreshold": 0.7},
    "lanes": [
        {"index": 1, "box": {"x": 40, "y": 30, "width": 750, "height": 1100}, "type": "marker",
         "signal": "present", "confidence": 0.97, "questionable": False, "reasons": [],
         "bands": [{"id": "b-1-1", "box": {"x": 60, "y": 200, "width": 700, "height": 18},
                    "yCenter": 209, "confidence": 0.95,
                    "molecularWeight": {"value": 10000, "unit": "bp"},
                    "questionable": False, "reasons": []}]},
        {"index": 2, "box": {"x": 790, "y": 30, "width": 750, "height": 1100}, "type": "sample",
         "signal": "present", "confidence": 0.91, "questionable": True,
         "reasons": ["low_confidence_band"],
         "bands": [{"id": "b-2-1", "box": {"x": 810, "y": 640, "width": 700, "height": 15},
                    "yCenter": 647.5, "confidence": 0.62,
                    "molecularWeight": {"value": 1200, "unit": "bp"},
                    "questionable": True, "reasons": ["below_questionable_threshold"]}]},
    ],
    "summary": {"laneCount": 2, "bandCount": 2, "questionableCount": 1, "markerLaneIndex": 1},
    "warnings": [],
}


class FakeEngine(Engine):
    name = "gelscope-fake"
    version = "0.0.1"

    def __init__(self, step_delay: float = 0.0, fail: bool = False):
        self.step_delay = step_delay
        self.fail = fail

    def analyze(self, image: Path, spec: Spec | None, task: str,
                on_progress: Callable[[str, float], None],
                is_cancelled: Callable[[], bool]) -> AnalysisResult:
        stages = _STAGES[:2] if task == "lanes" else _STAGES
        for i, stage in enumerate(stages):
            if is_cancelled():
                raise JobCancelled
            on_progress(stage, i / len(stages))
            if self.step_delay:
                time.sleep(self.step_delay)
        if self.fail:
            raise EngineError("fallo simulado")
        if is_cancelled():
            raise JobCancelled
        data = dict(_FIXED, task=task)
        if task == "lanes":
            data["lanes"] = [dict(ln, bands=[]) for ln in _FIXED["lanes"]]
            data["summary"] = dict(_FIXED["summary"], bandCount=0, questionableCount=0)
        if spec is not None:
            data["appliedSpec"] = spec.model_dump(mode="json")
        return AnalysisResult.model_validate(data)
