"""ClassicEngine: detección clásica sin pesos (perfiles de intensidad + scipy.signal).

Cubre RF-08 (carriles), RF-09 (clasificación), RF-10 (recorte/rotación), RF-12 (bandas),
RF-13 (presencia), RF-14 (peso molecular), RF-15 (cuestionables) y calidad (SRS 3.4).

Con rotación distinta de 0 el recorte se endereza para detectar, pero las coordenadas devueltas
vuelven al marco de la imagen original (`rotation.py`, D-74).
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import numpy as np
from scipy import ndimage, signal

from ..schemas import AnalysisResult, ModelInfo, Spec
from .base import Engine, EngineError, JobCancelled
from .common import RawBand, RawLane, assemble
from .imageio import GrayImage, load_gray
from .quality import check_image_quality
from .rotation import crop_separators, unrotate_lanes

LANE_PROMINENCE = 0.15  # fracción del rango del perfil de columnas
CENTER_FRACTION = 0.5  # parte central del carril usada para el perfil de filas


def prepare(img: GrayImage, spec: Spec | None) -> tuple[np.ndarray, int, int]:
    """preprocess (RF-10): recorte, rotación e inversión. Devuelve (matriz, x0, y0).

    El fondo claro con bandas oscuras se invierte para que las bandas sean picos.
    """
    data = img.data
    x0 = y0 = 0
    if spec is not None and spec.crop is not None:
        c = spec.crop
        x0, y0 = min(c.x, data.shape[1] - 1), min(c.y, data.shape[0] - 1)
        data = data[y0:y0 + c.height, x0:x0 + c.width]
    data = np.array(data, dtype=np.float32)  # copia propia
    if spec is not None and spec.noiseZone is not None:
        n = spec.noiseZone  # RF-10: la zona de ruido (marco original) se ignora; antes de girar
        ys, xs = slice(max(0, n.y - y0), max(0, n.y - y0 + n.height)), \
            slice(max(0, n.x - x0), max(0, n.x - x0 + n.width))
        data[ys, xs] = float(np.median(data))
    if spec is not None and abs(spec.rotationDeg) > 1e-6:
        data = ndimage.rotate(data, spec.rotationDeg, reshape=False, order=1, mode="nearest")
    if float(np.median(data)) > 0.5:
        data = 1.0 - data
    return data, x0, y0


def _contrast(profile: np.ndarray, peak: int, left: int, right: int) -> float:
    bg = float(np.percentile(profile, 5))
    top = float(profile[peak]) - bg
    if top <= 1e-9:
        return 0.0
    valley = max(float(profile[left]), float(profile[right])) - bg
    return max(0.0, (top - valley) / top)


def detect_lane_bounds(data: np.ndarray, spec: Spec | None, x_offset: int
                       ) -> list[tuple[int, int, float]]:
    """detectLanes (RF-08): devuelve [(x0, x1, confianza)] en coordenadas del recorte.

    Respeta laneSeparatorsX y laneCount de la especificación.
    """
    w = data.shape[1]
    if spec is not None and spec.laneSeparatorsX:
        seps = crop_separators(spec, x_offset, w)
        edges = [0, *seps, w]
        return [(a, b, 1.0) for a, b in zip(edges, edges[1:], strict=False) if b > a]

    profile = data.mean(axis=0)
    smooth = ndimage.gaussian_filter1d(profile, max(2.0, w / 150))
    rng = float(smooth.max() - smooth.min())
    if rng <= 1e-9:
        raise EngineError("No se detectaron carriles: la imagen no tiene señal")
    want = spec.laneCount if spec is not None else None
    peaks, props = signal.find_peaks(
        smooth, prominence=(0.02 if want else LANE_PROMINENCE) * rng,
        distance=max(5, w // 80))
    if want and len(peaks) > want:  # se conservan los más prominentes
        keep = np.sort(np.argsort(props["prominences"])[::-1][:want])
        peaks = peaks[keep]
    if len(peaks) == 0:
        raise EngineError("No se detectaron carriles")
    if want and len(peaks) < want:  # división uniforme cuando faltan picos
        edges = np.linspace(0, w, want + 1).astype(int)
        return [(int(a), int(b), 0.5) for a, b in zip(edges, edges[1:], strict=False)]

    valleys = [int(a + np.argmin(smooth[a:b + 1])) for a, b in zip(peaks, peaks[1:], strict=False)]
    pitch = float(np.median(np.diff(peaks))) if len(peaks) > 1 else w / 2
    left_edge = max(0, int(peaks[0] - pitch / 2))
    right_edge = min(w, int(peaks[-1] + pitch / 2))
    edges = [left_edge, *valleys, right_edge]
    out = []
    for i, p in enumerate(peaks):
        lv = valleys[i - 1] if i > 0 else left_edge
        rv = valleys[i] if i < len(valleys) else min(right_edge, w - 1)
        conf = _contrast(smooth, int(p), lv, rv) / 0.6
        out.append((edges[i], edges[i + 1], float(np.clip(conf, 0.0, 1.0))))
    return out


def lane_row_peaks(data: np.ndarray, x0: int, x1: int):
    """Perfil por filas de la parte central del carril y sus picos (candidatos)."""
    width = x1 - x0
    pad = int(width * (1 - CENTER_FRACTION) / 2)
    cols = data[:, x0 + pad:max(x0 + pad + 1, x1 - pad)]
    raw = cols.mean(axis=1)
    sigma = max(1.0, data.shape[0] / 500)
    smooth = ndimage.gaussian_filter1d(raw, sigma)
    noise = 1.4826 * float(np.median(np.abs(np.diff(raw) - np.median(np.diff(raw))))) / 2**0.5
    noise_s = noise / max(1.0, (2 * np.sqrt(np.pi) * sigma)) ** 0.5
    floor = max(5 * noise_s, 1e-4)
    peaks, props = signal.find_peaks(smooth, prominence=floor,
                                     distance=max(4, data.shape[0] // 150))
    return smooth, peaks, props["prominences"], noise_s


class ClassicEngine(Engine):
    name = "gelscope-classic"
    version = "0.1.0"

    def analyze(self, image: Path, spec: Spec | None, task: str,
                on_progress: Callable[[str, float], None],
                is_cancelled: Callable[[], bool]) -> AnalysisResult:
        def check() -> None:
            if is_cancelled():
                raise JobCancelled

        on_progress("preparing", 0.0)
        img = load_gray(image)
        check()
        data, ox, oy = prepare(img, spec)
        h, w = data.shape
        check()

        on_progress("lanes", 0.25)
        bounds = detect_lane_bounds(data, spec, ox)
        types = {ln.index: ln.type for ln in (spec.lanes or [])} if spec else {}
        raw_lanes = []
        for i, (a, b, conf) in enumerate(bounds, 1):
            default = "marker" if (i == 1 and spec and spec.marker) else "sample"
            raw_lanes.append(RawLane(index=i, x0=a + ox, x1=b + ox, y0=oy, y1=oy + h,
                                     confidence=conf, type=types.get(i, default)))
        check()

        if task == "full":
            on_progress("bands", 0.5)
            self._detect_bands(data, bounds, raw_lanes, spec, ox, oy, on_progress, check)

        on_progress("molecular_weight", 0.75)
        edge = self._edge_signal(data, bounds, raw_lanes)
        unrotate_lanes(raw_lanes, w, h, spec.rotationDeg if spec else 0.0, ox, oy)
        warnings = check_image_quality(img, raw_lanes, edge)
        check()
        return assemble(raw_lanes, spec, task, img.width, img.height,
                        ModelInfo(name=self.name, version=self.version), warnings)

    @staticmethod
    def _edge_signal(data: np.ndarray, bounds, raw_lanes) -> bool:
        """Gel cortado: señal fuerte pegada al borde izquierdo o derecho del recorte."""
        profile = data.mean(axis=0)
        top, bg = float(profile.max()), float(np.percentile(profile, 5))
        k = max(2, data.shape[1] // 100)
        edges = (float(profile[:k].mean()), float(profile[-k:].mean()))
        return top - bg > 1e-6 and any((e - bg) > 0.6 * (top - bg) for e in edges)

    @staticmethod
    def _detect_bands(data, bounds, raw_lanes, spec, ox, oy, on_progress, check) -> None:
        """detectBands (RF-12, RF-13): picos por carril con prominencia relativa al umbral."""
        threshold = spec.bandThreshold if spec else 0.5
        per_lane = {}
        ref = 0.0
        for rl, (a, b, _) in zip(raw_lanes, bounds, strict=True):
            if rl.type in ("excluded", "empty"):
                continue
            smooth, peaks, prom, noise = lane_row_peaks(data, a, b)
            per_lane[rl.index] = (smooth, peaks, prom, noise, a, b)
            if len(prom):
                ref = max(ref, float(prom.max()))
        n = max(1, len(per_lane))
        for i, rl in enumerate(raw_lanes):
            check()
            if rl.index not in per_lane:
                continue
            smooth, peaks, prom, noise, a, b = per_lane[rl.index]
            on_progress("bands", 0.5 + 0.25 * (i + 1) / n)
            if not len(peaks) or ref <= 0:
                continue
            widths = signal.peak_widths(smooth, peaks, rel_height=0.5)
            pad = int((b - a) * (1 - CENTER_FRACTION) / 2) // 2
            for pk, pr, y0, y1 in zip(peaks, prom, widths[2], widths[3], strict=True):
                rel = float(pr) / ref
                if rel < threshold:
                    continue
                snr = float(np.clip(pr / (10 * noise + 1e-9), 0, 1))
                conf = float(np.clip(0.7 * min(rel, 1.0) + 0.3 * snr, 0, 1))
                rl.bands.append(RawBand(
                    x0=a + pad + ox, x1=b - pad + ox, y0=oy + float(y0), y1=oy + float(y1),
                    y_center=oy + float(pk), confidence=conf))
