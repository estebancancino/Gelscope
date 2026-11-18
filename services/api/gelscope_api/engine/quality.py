"""checkImageQuality: advertencias de saturación, desenfoque y gel incompleto (SRS 3.4).

Son heurísticas; sus umbrales deben calibrarse con imágenes reales del laboratorio.
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage

from ..schemas import Warning
from .common import RawLane
from .imageio import GrayImage

SATURATED_FRACTION = 0.01  # más del 1 % de píxeles en el máximo
BLUR_RATIO = 0.05  # gradiente p99.5 / rango; nítido sintético ≈ 0.13, borroso (σ=14 px) ≈ 0.03
MAX_SIDE = 2048


def _decimate(a: np.ndarray) -> np.ndarray:
    f = max(1, int(np.ceil(max(a.shape) / MAX_SIDE)))
    if f == 1:
        return a
    h, w = (a.shape[0] // f) * f, (a.shape[1] // f) * f
    return a[:h, :w].reshape(h // f, f, w // f, f).mean(axis=(1, 3))


def sharpness_ratio(data: np.ndarray) -> float:
    """Gradiente máximo típico relativo al contraste de la imagen (menor = más borrosa)."""
    a = ndimage.gaussian_filter(_decimate(data), 1.0)
    if min(a.shape) < 2:  # np.gradient necesita al menos 2 muestras por eje
        return 0.0
    gy, gx = np.gradient(a)
    grad = np.hypot(gx, gy)
    lo, hi = np.percentile(a, [1, 99.5])
    rng = float(hi - lo)
    return float(np.percentile(grad, 99.5) / rng) if rng > 1e-6 else 0.0


def check_image_quality(img: GrayImage, lanes: list[RawLane] | None = None,
                        edge_signal: bool = False) -> list[Warning]:
    """Devuelve las advertencias de calidad. *edge_signal* indica que hay señal de gel pegada
    al borde izquierdo o derecho de la imagen (gel cortado)."""
    out: list[Warning] = []
    if img.saturated > SATURATED_FRACTION:
        out.append(Warning(code="saturated_image",
                           message="La imagen está saturada; las bandas intensas pueden "
                                   "estar subestimadas."))
    if sharpness_ratio(img.data) < BLUR_RATIO:
        out.append(Warning(code="blurry_image",
                           message="La imagen parece desenfocada; revise las bandas."))
    h = img.data.shape[0]
    edge = max(3.0, 0.01 * h)  # banda a menos de 1 % del borde superior o inferior
    touches = any(b.y0 <= edge or b.y1 >= h - edge for ln in lanes or [] for b in ln.bands)
    if touches or edge_signal:
        out.append(Warning(code="incomplete_gel",
                           message="El gel parece cortado en el borde de la imagen."))
    return out
