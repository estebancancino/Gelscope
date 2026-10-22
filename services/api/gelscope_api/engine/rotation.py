"""Rotación (RF-10) sin salir del marco de la imagen original (CLAUDE.md, D-74).

El motor endereza el recorte con `ndimage.rotate(..., reshape=False)`, que gira alrededor del
centro del arreglo ((n-1)/2). Todo lo que ve el exterior (cajas, separadores de la spec) está en
píxeles de la imagen original:

- Las **bandas** se devuelven con la envolvente de su caja girada de vuelta.
- Los **carriles** son franjas verticales en el marco enderezado y tiras inclinadas en la imagen
  original; como la caja es rectangular se usa su extensión horizontal donde la tira cruza la
  fila central del recorte (aproximación: en los extremos superior e inferior la tira se desvía
  ±(alto/2)·tan(ángulo)).
- Los **separadores** de la spec se convierten al marco enderezado con la misma convención.
"""
from __future__ import annotations

import math

from ..schemas import Spec
from .common import RawLane


def _cos_sin(deg: float) -> tuple[float, float]:
    t = math.radians(deg)
    return math.cos(t), math.sin(t)


def unrotate_point(x: float, y: float, w: int, h: int, deg: float) -> tuple[float, float]:
    """Punto del recorte enderezado -> punto del recorte original (coordenadas del recorte)."""
    c, s = _cos_sin(deg)
    cx, cy = (w - 1) / 2, (h - 1) / 2
    dx, dy = x - cx, y - cy
    return cx + dx * c - dy * s, cy + dx * s + dy * c


def lane_x_to_original(x: float, w: int, deg: float) -> float:
    """x de una franja vertical enderezada donde su tira cruza la fila central del recorte."""
    c, _ = _cos_sin(deg)
    cx = (w - 1) / 2
    return cx + (x - cx) / c


def separator_to_rotated(x: float, w: int, deg: float) -> float:
    """Inversa de `lane_x_to_original`: separador (marco original) -> marco enderezado."""
    c, _ = _cos_sin(deg)
    cx = (w - 1) / 2
    return cx + (x - cx) * c


def crop_separators(spec: Spec | None, ox: int, w: int) -> list[int]:
    """Separadores de la spec en el marco del recorte enderezado (dentro de 0 < x < w)."""
    if spec is None or not spec.laneSeparatorsX:
        return []
    deg = spec.rotationDeg
    out = set()
    for s in spec.laneSeparatorsX:
        x = s - ox
        if abs(deg) > 1e-6:
            x = round(separator_to_rotated(x, w, deg))
        if 0 < x < w:
            out.add(int(x))
    return sorted(out)


def unrotate_lanes(lanes: list[RawLane], w: int, h: int, deg: float, ox: int, oy: int) -> None:
    """Pasa carriles y bandas (con el desplazamiento del recorte) al marco original, en sitio."""
    if abs(deg) <= 1e-6:
        return
    for lane in lanes:
        lane.x0 = int(math.floor(lane_x_to_original(lane.x0 - ox, w, deg))) + ox
        lane.x1 = int(math.ceil(lane_x_to_original(lane.x1 - ox, w, deg))) + ox
        for b in lane.bands:
            corners = [unrotate_point(x - ox, y - oy, w, h, deg)
                       for x in (b.x0, b.x1) for y in (b.y0, b.y1)]
            xs, ys = [p[0] for p in corners], [p[1] for p in corners]
            _, yc = unrotate_point((b.x0 + b.x1) / 2 - ox, b.y_center - oy, w, h, deg)
            b.x0, b.x1 = int(math.floor(min(xs))) + ox, int(math.ceil(max(xs))) + ox
            b.y0, b.y1, b.y_center = min(ys) + oy, max(ys) + oy, yc + oy
