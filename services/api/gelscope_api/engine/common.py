"""Lógica común a ambos motores: peso molecular, cuestionables y ensamblado del resultado."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from ..schemas import (
    AnalysisResult,
    Band,
    Box,
    ImageSize,
    Lane,
    Marker,
    ModelInfo,
    MolecularWeight,
    Spec,
    SpecLane,
    Summary,
    Warning,
)

MIN_MARKER_R2 = 0.9


@dataclass
class RawBand:
    """Banda detectada, en píxeles de la imagen original."""

    x0: int
    x1: int
    y0: float
    y1: float
    y_center: float
    confidence: float


@dataclass
class RawLane:
    index: int
    x0: int
    x1: int
    y0: int
    y1: int
    confidence: float
    type: str = "sample"
    bands: list[RawBand] = field(default_factory=list)


@dataclass
class Calibration:
    """Curva log10(peso) vs posición vertical del marcador (RF-14)."""

    ys: np.ndarray
    log_w: np.ndarray
    unit: str

    def predict(self, y: float) -> float:
        """Interpola entre bandas del marcador; extrapola con el tramo extremo más cercano."""
        ys, lw = self.ys, self.log_w
        if ys[0] <= y <= ys[-1]:
            return float(10 ** np.interp(y, ys, lw))
        i, j = (0, 1) if y < ys[0] else (-2, -1)
        slope = (lw[j] - lw[i]) / (ys[j] - ys[i])
        return float(10 ** (lw[i] + slope * (y - ys[i])))

    def in_range(self, y: float) -> bool:
        return bool(self.ys[0] <= y <= self.ys[-1])


def _r2(ys: np.ndarray, lw: np.ndarray) -> float:
    if len(ys) < 2 or np.std(ys) == 0 or np.std(lw) == 0:
        return 0.0
    return float(np.corrcoef(ys, lw)[0, 1] ** 2)


def fit_marker(lane: RawLane, marker: Marker) -> tuple[Calibration | None, list[int], str]:
    """Empareja las bandas del carril marcador con los pesos conocidos (RF-14).

    Devuelve (calibración o None, índices de bandas emparejadas, motivo si no es válida).
    """
    weights = sorted(marker.weights, reverse=True)
    order = sorted(range(len(lane.bands)), key=lambda i: lane.bands[i].y_center)
    nb, nw = len(order), len(weights)
    if nw < 2:
        return None, [], "El marcador necesita al menos dos pesos"
    if nb < 2:
        return None, [], "El carril marcador tiene menos de dos bandas"
    if nb >= nw:  # sobran bandas: se usan las más intensas
        strongest = sorted(order, key=lambda i: -lane.bands[i].confidence)[:nw]
        matched = sorted(strongest, key=lambda i: lane.bands[i].y_center)
        lw = np.log10(weights)
    else:  # faltan bandas: ventana contigua de pesos con mejor ajuste log-lineal
        if nb < 3:
            return None, [], "Bandas insuficientes para identificar el marcador"
        ys = np.array([lane.bands[i].y_center for i in order])
        best = max(range(nw - nb + 1), key=lambda s: _r2(ys, np.log10(weights[s:s + nb])))
        matched, lw = order, np.log10(weights[best:best + nb])
    ys = np.array([lane.bands[i].y_center for i in matched])
    if _r2(ys, lw) < MIN_MARKER_R2 or np.polyfit(ys, lw, 1)[0] >= 0:
        return None, [], "Las bandas del marcador no siguen la escala indicada"
    return Calibration(ys, lw, marker.unit), matched, ""


def _box(x0: float, y0: float, x1: float, y1: float, w: int, h: int) -> Box:
    x0 = int(max(0, min(round(x0), w - 1)))
    y0 = int(max(0, min(round(y0), h - 1)))
    x1 = int(max(x0 + 1, min(round(x1), w)))
    y1 = int(max(y0 + 1, min(round(y1), h)))
    return Box(x=x0, y=y0, width=x1 - x0, height=y1 - y0)


def assemble(
    raw_lanes: list[RawLane],
    spec: Spec | None,
    task: str,
    width: int,
    height: int,
    model: ModelInfo,
    warnings: list[Warning],
) -> AnalysisResult:
    """Construye el AnalysisResult: señal por carril (RF-13), peso molecular (RF-14) y
    elementos cuestionables (RF-15)."""
    base = spec or Spec(bandThreshold=0.5, questionableThreshold=0.7)
    qthr = base.questionableThreshold
    warnings = list(warnings)

    calib, matched, marker_lane = None, [], None
    if task == "full":
        marker_lane = next((ln for ln in raw_lanes if ln.type == "marker" and ln.bands), None)
        if base.marker is None or marker_lane is None:
            why = ("No se indicó un marcador de peso" if base.marker is None
                   else "No hay un carril marcador con bandas")
            warnings.append(Warning(code="no_valid_marker", message=why))
        else:
            calib, matched, why = fit_marker(marker_lane, base.marker)
            if calib is None:
                warnings.append(Warning(code="no_valid_marker", message=why))

    lanes: list[Lane] = []
    n_bands = n_quest = 0
    for ln in raw_lanes:
        if ln.type == "excluded":
            signal = "excluded"
        elif ln.type == "empty":
            signal = "empty"
        elif task == "lanes":
            signal = "present"
        else:
            signal = "present" if ln.bands else "absent"
        bands: list[Band] = []
        order = sorted(ln.bands, key=lambda b: b.y_center)
        position = {id(x): i for i, x in enumerate(ln.bands)}
        for k, b in enumerate(order, 1):
            reasons: list[str] = []
            mw = None
            if calib is not None:
                known = ln is marker_lane and position[id(b)] in matched
                if known:
                    pos = matched.index(position[id(b)])
                    mw = MolecularWeight(value=round(float(10 ** calib.log_w[pos]), 2),
                                         unit=calib.unit)
                else:
                    mw = MolecularWeight(value=round(calib.predict(b.y_center), 2),
                                         unit=calib.unit)
                    if not calib.in_range(b.y_center):
                        reasons.append("outside_marker_range")
            if b.confidence < qthr:
                reasons.insert(0, "below_questionable_threshold")
            bands.append(Band(
                id=f"b-{ln.index}-{k}", box=_box(b.x0, b.y0, b.x1, b.y1, width, height),
                yCenter=round(b.y_center, 2), confidence=round(float(b.confidence), 4),
                molecularWeight=mw, questionable=bool(reasons), reasons=reasons))
        lane_reasons: list[str] = []
        if signal in ("present", "absent") and ln.confidence < qthr:
            lane_reasons.append("ambiguous_signal")
        if any(b.questionable for b in bands):
            lane_reasons.append("low_confidence_band")
        if ln is marker_lane and base.marker and len(ln.bands) != len(base.marker.weights):
            lane_reasons.append("marker_band_mismatch")
        n_bands += len(bands)
        n_quest += sum(b.questionable for b in bands)
        n_quest += int(bool(lane_reasons) and not any(b.questionable for b in bands))
        lanes.append(Lane(
            index=ln.index, box=_box(ln.x0, ln.y0, ln.x1, ln.y1, width, height), type=ln.type,
            signal=signal, confidence=round(float(ln.confidence), 4),
            questionable=bool(lane_reasons), reasons=lane_reasons, bands=bands))

    seps = [ln.x0 for ln in raw_lanes[1:]]
    applied = base.model_copy(update={
        "laneCount": len(raw_lanes),
        "laneSeparatorsX": base.laneSeparatorsX if base.laneSeparatorsX is not None else seps,
        "lanes": [SpecLane(index=ln.index, type=ln.type) for ln in raw_lanes],
    })
    marker_idx = marker_lane.index if marker_lane is not None else None
    return AnalysisResult(
        jobId="00000000-0000-0000-0000-000000000000", task=task, model=model,
        image=ImageSize(width=width, height=height), appliedSpec=applied, lanes=lanes,
        summary=Summary(laneCount=len(lanes), bandCount=n_bands, questionableCount=n_quest,
                        markerLaneIndex=marker_idx),
        warnings=warnings)
