"""Modelos Pydantic equivalentes a docs/openapi.yaml."""
from __future__ import annotations

from typing import Annotated, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_serializer

LaneType = Literal["marker", "control", "sample", "empty", "excluded"]
JobState = Literal["queued", "running", "completed", "failed", "cancelled", "expired"]
Stage = Literal["preparing", "lanes", "bands", "molecular_weight"]
Task = Literal["lanes", "full"]
Unit = Literal["bp", "kDa"]


class _Model(BaseModel):
    _keep_null: ClassVar[tuple[str, ...]] = ()

    @model_serializer(mode="wrap")
    def _drop_none(self, handler):
        # Los campos opcionales no anulables se omiten; los anulables se declaran aparte.
        data = handler(self)
        nullable = self._keep_null
        return {k: v for k, v in data.items() if v is not None or k in nullable}


class Box(_Model):
    x: int = Field(ge=0)
    y: int = Field(ge=0)
    width: int = Field(ge=1)
    height: int = Field(ge=1)


class SpecLane(_Model):
    index: int = Field(ge=1)
    type: LaneType


class Marker(_Model):
    name: str
    unit: Unit
    weights: list[Annotated[float, Field(gt=0)]]  # de mayor a menor


class Spec(_Model):
    crop: Box | None = None
    rotationDeg: float = Field(default=0, ge=-45, le=45)
    laneCount: int | None = Field(default=None, ge=1, le=200)
    laneSeparatorsX: list[int] | None = Field(default=None, max_length=200)
    lanes: list[SpecLane] | None = Field(default=None, max_length=200)
    noiseZone: Box | None = None
    bandThreshold: float = Field(ge=0, le=1)
    questionableThreshold: float = Field(ge=0, le=1)
    marker: Marker | None = None


class JobMetadata(_Model):
    imageSha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    format: Literal["tiff", "png", "jpeg"]
    width: int = Field(ge=1)
    height: int = Field(ge=1)
    clientVersion: str


class MolecularWeight(_Model):
    value: float
    unit: Unit


class Band(_Model):
    id: str
    box: Box
    yCenter: float
    confidence: float = Field(ge=0, le=1)
    molecularWeight: MolecularWeight | None
    questionable: bool
    reasons: list[str]
    _keep_null: ClassVar[tuple[str, ...]] = ("molecularWeight",)


class Lane(_Model):
    index: int = Field(ge=1)
    box: Box
    type: LaneType
    signal: Literal["present", "absent", "empty", "excluded"]
    confidence: float = Field(ge=0, le=1)
    questionable: bool
    reasons: list[str]
    bands: list[Band]


class Warning(_Model):
    code: Literal["no_valid_marker", "saturated_image", "blurry_image", "incomplete_gel"]
    message: str


class ModelInfo(_Model):
    name: str
    version: str


class ImageSize(_Model):
    width: int
    height: int


class Summary(_Model):
    laneCount: int
    bandCount: int
    questionableCount: int
    markerLaneIndex: int | None = None
    _keep_null: ClassVar[tuple[str, ...]] = ("markerLaneIndex",)


class AnalysisResult(_Model):
    jobId: UUID
    task: Task
    model: ModelInfo
    image: ImageSize
    appliedSpec: Spec
    lanes: list[Lane]
    summary: Summary
    warnings: list[Warning]
