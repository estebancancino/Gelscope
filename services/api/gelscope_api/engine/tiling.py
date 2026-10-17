"""Inferencia por mosaicos de 1024 px con 64 px de solape (RAM independiente del tamaño)."""
from __future__ import annotations

from collections.abc import Callable, Iterator

import numpy as np

from .base import JobCancelled

TILE = 1024
OVERLAP = 64


def _starts(length: int, size: int, step: int) -> list[int]:
    out, s = [], 0
    while True:
        out.append(s)
        if s + size >= length:
            return out
        s += step


def iter_tiles(height: int, width: int, size: int = TILE,
               overlap: int = OVERLAP) -> Iterator[tuple[int, int, int, int]]:
    """Rectángulos (y0, y1, x0, x1) que cubren la imagen; los vecinos se solapan *overlap* px."""
    step = max(1, size - overlap)
    for y0 in _starts(height, size, step):
        for x0 in _starts(width, size, step):
            yield y0, min(y0 + size, height), x0, min(x0 + size, width)


def predict_tiled(
    image: np.ndarray,
    predictor: Callable[[np.ndarray], np.ndarray],
    is_cancelled: Callable[[], bool],
    on_progress: Callable[[float], None] | None = None,
    size: int = TILE,
    overlap: int = OVERLAP,
) -> np.ndarray:
    """Aplica *predictor* (mosaico -> mapa de probabilidad del mismo tamaño) y promedia solapes.

    Revisa la cancelación entre mosaicos (RF-07).
    """
    h, w = image.shape
    acc = np.zeros((h, w), np.float32)
    cnt = np.zeros((h, w), np.float32)
    tiles = list(iter_tiles(h, w, size, overlap))
    for i, (y0, y1, x0, x1) in enumerate(tiles):
        if is_cancelled():
            raise JobCancelled
        acc[y0:y1, x0:x1] += predictor(image[y0:y1, x0:x1])
        cnt[y0:y1, x0:x1] += 1
        if on_progress:
            on_progress((i + 1) / len(tiles))
    return acc / cnt
