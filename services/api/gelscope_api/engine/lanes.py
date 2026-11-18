"""Carriles a partir de la máscara de bandas (U-Net) y de los pocillos.

La U-Net solo segmenta bandas; los carriles hay que inferirlos. En geles reales hay carriles
vacíos (sin bandas) y bandas que se tocan entre carriles vecinos, así que:

1. Las componentes conexas de la máscara se agrupan en carriles por solapamiento horizontal.
2. El paso entre carriles se estima como el mínimo común de las distancias entre grupos.
3. Se construye una rejilla regular (centro = x0 + k·paso) que cubre las bandas y se extiende
   hasta los bordes del gel, de modo que los carriles vacíos también existen.
4. Los pocillos (ranuras de la fila superior) fijan la fase de la rejilla cuando se ven con
   claridad; si no, se usa la fase de las bandas.

Cubre RF-08 (carriles) y RF-09 (los vacíos se informan como tales).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy import ndimage

MIN_AREA = 20
MIN_PITCH_FRAC = 0.025  # paso mínimo entre carriles, como fracción del ancho de la imagen
MAX_PITCH_FRAC = 0.2
MIN_PITCH_OVER_BAND = 1.05  # el paso es al menos 1,05 veces el ancho mediano de las bandas
BAND_FILL_MIN = 0.5  # por debajo de esta fracción banda/carril el paso puede ser un múltiplo del real
MIN_INTERVALS_FOR_GAPS = 4  # intervalos iguales al paso desde los que no se sospecha de carriles vacíos
BAND_FILL_TYPICAL = 0.75  # fracción típica del carril que ocupa una banda
SNAP_MAX = 0.2 # los pocillos solo afinan la fase de las bandas si quedan a menos de 0,2 pasos


@dataclass
class Component:
    """Componente conexa de la máscara (en coordenadas del recorte)."""

    x0: int
    x1: int
    y0: int
    y1: int
    area: int
    conf: float

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2


@dataclass
class LaneGrid:
    centers: list[float]  # un centro por carril, de izquierda a derecha
    pitch: float
    edges: list[float]  # len(centers) + 1 límites verticales
    source: str  # «pocillos» o «bandas»


def components_from_mask(prob: np.ndarray, threshold: float = 0.5) -> list[Component]:
    """Componentes conexas de la máscara con área suficiente."""
    labels, _ = ndimage.label(prob >= threshold)
    out: list[Component] = []
    for i, sl in enumerate(ndimage.find_objects(labels), 1):
        if sl is None:
            continue
        sel = labels[sl] == i
        area = int(sel.sum())
        if area < MIN_AREA:
            continue
        ys, xs = sl
        out.append(Component(xs.start, xs.stop, ys.start, ys.stop, area, float(prob[sl][sel].mean())))
    return out


def grow_components(comps: list[Component], gray: np.ndarray, level: float = 0.5) -> list[Component]:
    """Extiende cada componente en horizontal hasta donde la señal sigue sobre el fondo.

    La U-Net a veces solo marca el borde brillante de una banda (un arco fino); el ancho real se
    recupera de la imagen: desde la componente se avanza hacia ambos lados mientras la intensidad
    de las filas de la banda supere `level` entre el fondo local y la mediana dentro de la máscara.
    """
    h, w = gray.shape
    out: list[Component] = []
    for c in comps:
        ya, yb = max(0, c.y0 - 2), min(h, c.y1 + 2)
        prof = ndimage.uniform_filter1d(gray[ya:yb].max(axis=0), 5)
        inside = float(np.median(prof[c.x0:c.x1]))
        span = int(max(60, 3 * (c.x1 - c.x0)))
        lo_x, hi_x = max(0, c.x0 - span), min(w, c.x1 + span)
        background = float(np.percentile(prof[lo_x:hi_x], 10))
        thr = background + level * max(inside - background, 1e-6)
        x0, x1 = c.x0, c.x1
        while x0 > lo_x and prof[x0 - 1] >= thr:
            x0 -= 1
        while x1 < hi_x and prof[x1] >= thr:
            x1 += 1
        out.append(Component(x0, x1, c.y0, c.y1, c.area, c.conf))
    return out


def group_by_lane(comps: list[Component]) -> list[list[Component]]:
    """Agrupa componentes que se solapan horizontalmente (mismo carril)."""
    order = sorted(comps, key=lambda c: c.cx)
    groups: list[list[Component]] = []
    for c in order:
        for g in groups:
            lo, hi = min(m.x0 for m in g), max(m.x1 for m in g)
            overlap = min(hi, c.x1) - max(lo, c.x0)
            if overlap > 0.5 * min(hi - lo, c.x1 - c.x0):
                g.append(c)
                break
        else:
            groups.append([c])
    return groups


def _group_center(g: list[Component]) -> float:
    w = np.array([m.area for m in g], dtype=float)
    return float(np.average([m.cx for m in g], weights=w))


def estimate_pitch(centers: list[float], image_width: int, band_width: float = 0.0) -> float | None:
    """Paso entre carriles: el valor p con que todas las distancias entre grupos son múltiplos de p.

    Cualquier submúltiplo también encaja, así que el paso no puede ser menor que el ancho típico
    de una banda (una banda ocupa buena parte de su carril). Con un solo grupo no hay forma de
    estimarlo (devuelve None).
    """
    if len(centers) < 2:
        return None
    d = np.diff(sorted(centers))
    d = d[d > 0]
    lo = max(MIN_PITCH_FRAC * image_width, MIN_PITCH_OVER_BAND * band_width)
    # en geles de pocos carriles el paso supera el 20 % del ancho: el tope sigue al ancho de banda
    hi = min(0.5 * image_width, max(MAX_PITCH_FRAC * image_width, 4 * band_width))
    best_p, best_score = None, np.inf
    fits: list[tuple[float, float]] = []  # (paso, error relativo)
    for p in np.arange(max(lo, 8), hi + 1.0, 1.0):
        k = np.maximum(np.round(d / p), 1)
        err = float(np.mean(np.abs(d - k * p) / p))  # error relativo al paso
        fits.append((float(p), err))
        # preferir pasos mayores cuando el error es casi igual (evita submúltiplos)
        score = err + 0.0004 * (hi - p) / max(p, 1)
        if score < best_score:
            best_p, best_score = float(p), score
    if best_p is None or band_width <= 0 or band_width / best_p >= BAND_FILL_MIN:
        return best_p
    # con ≥4 intervalos y todos iguales al paso no hay huecos: que cada otro carril quede vacío
    # a lo largo de todo el gel es mucho menos plausible que bandas angostas
    if len(d) >= MIN_INTERVALS_FOR_GAPS and bool(np.all(np.round(d / best_p) == 1)):
        return best_p
    # Un paso con bandas muy angostas para su carril puede ser un múltiplo del real (carriles
    # alternos vacíos): entre los pasos con error casi igual se toma el que da a la banda un
    # ancho típico de carril (~75 %).
    best_err = min(e for p, e in fits if p == best_p)
    near = [p for p, e in fits if e <= best_err + 0.02 and p < best_p]
    if near:
        return min(near, key=lambda p: abs(band_width / p - BAND_FILL_TYPICAL))
    return best_p


def refine_pitch(centers: list[float], weights: list[float], pitch: float, phase: float) -> tuple[float, float]:
    """Ajusta paso y fase por mínimos cuadrados: centro_k = fase + k·paso (k entero por grupo).

    El paso estimado por distancias es grueso (±5 %); con varios carriles el ajuste lo afina y
    evita que el error se acumule hacia los bordes del gel.
    """
    c = np.asarray(centers, dtype=float)
    k = np.round((c - phase) / pitch)
    if len(np.unique(k)) < 3:  # con menos de 3 carriles distintos no se puede afinar el paso
        return pitch, phase
    w = np.sqrt(np.asarray(weights, dtype=float))
    a = np.vstack([np.ones_like(k), k]).T * w[:, None]
    (b0, b1), *_ = np.linalg.lstsq(a, c * w, rcond=None)
    if not (0.85 * pitch <= b1 <= 1.15 * pitch):
        return pitch, phase
    return float(b1), float(b0 % b1)


def gel_extent(gray: np.ndarray) -> tuple[float, float]:
    """Extensión horizontal del gel: columnas más claras que el fondo oscuro de la imagen."""
    prof = ndimage.uniform_filter1d(gray.mean(axis=0), max(3, gray.shape[1] // 100))
    lo, hi = float(np.percentile(prof, 5)), float(np.percentile(prof, 95))
    if hi - lo < 1e-4:
        return 0.0, float(gray.shape[1])
    on = np.where(prof > lo + 0.35 * (hi - lo))[0]
    if len(on) == 0:
        return 0.0, float(gray.shape[1])
    return float(on[0]), float(on[-1])


def well_phase(gray: np.ndarray, pitch: float, y_top: int, y_bottom: int) -> float | None:
    """Fase (x0 en [0, paso)) de la rejilla que mejor alinea los pocillos, o None.

    Los pocillos son ranuras repetidas, más oscuras (o más claras) que el gel, en una franja de
    filas por encima de las bandas. Se toma el perfil horizontal de la franja, se le quita la
    tendencia y se busca la fase cuya suma sobre la rejilla destaca más (con signo: ranuras oscuras
    o claras).

    Esta fase **no es fiable por sí sola** (en fotos con ranuras casi invisibles es ruido), por eso
    `build_grid` solo la usa para afinar la fase de las bandas cuando ambas coinciden.
    """
    h, w = gray.shape
    y0, y1 = max(0, y_top), min(h, y_bottom)
    if y1 - y0 < 8 or pitch < 8:
        return None
    strip = gray[y0:y1]
    hp_rows = ndimage.gaussian_filter1d(strip, max(2.0, pitch / 25), axis=1) - ndimage.uniform_filter1d(
        strip, int(pitch * 1.5) | 1, axis=1)
    # Las ranuras ocupan pocas filas: se usa la ventana de filas con más energía de alta frecuencia
    win = max(4, min(24, strip.shape[0]))
    energy = ndimage.uniform_filter1d(np.abs(hp_rows).mean(axis=1), win)
    c = int(np.argmax(energy))
    lo = max(0, min(c - win // 2, strip.shape[0] - win))
    hp = hp_rows[lo:lo + win].mean(axis=0)
    n = max(int(round(pitch)), 1)
    best_phase, best_gain = None, 0.0
    for sign in (1.0, -1.0):
        scores = np.empty(n)
        for ph in range(n):
            xs = np.arange(ph, w, pitch).astype(int)
            scores[ph] = (sign * hp[np.clip(xs, 0, w - 1)]).mean()
        gain = float(scores.max() - scores.mean())
        if gain > best_gain:
            best_phase, best_gain = float(np.argmax(scores)), gain
    return best_phase


def build_grid(
    comps: list[Component], gray: np.ndarray, image_width: int, wells_gray: np.ndarray | None = None
) -> LaneGrid | None:
    """Rejilla de carriles. Devuelve None si no hay componentes suficientes."""
    groups = group_by_lane(comps)
    if not groups:
        return None
    centers = [_group_center(g) for g in groups]
    band_width = float(np.median([np.median([m.x1 - m.x0 for m in g]) for g in groups]))
    pitch = estimate_pitch(centers, image_width, band_width)
    gx0, gx1 = gel_extent(gray)
    if pitch is None:  # un solo carril con bandas
        c = centers[0]
        widths = [max(m.x1 - m.x0 for m in groups[0])]
        pitch = max(float(widths[0]) * 1.3, 40.0)
    # fase por bandas: promedio circular de (cx mod pitch)
    ang = 2 * np.pi * (np.array(centers) % pitch) / pitch
    phase_bands = float((np.angle(np.exp(1j * ang).mean()) / (2 * np.pi) * pitch) % pitch)
    pitch, phase_bands = refine_pitch(centers, [sum(m.area for m in g) for g in groups], pitch, phase_bands)
    phase, source = phase_bands, "bandas"
    if wells_gray is not None:
        top_y = min(m.y0 for m in comps)
        wp = well_phase(wells_gray, pitch, gel_top_row(wells_gray) + 6, top_y - 6)
        if wp is not None:
            d = (wp - phase_bands + pitch / 2) % pitch - pitch / 2  # diferencia circular
            if abs(d) <= SNAP_MAX * pitch:
                phase, source = (phase_bands + d) % pitch, "pocillos"
    # rejilla de centros: de gx0+pitch/2 a gx1-pitch/2, y siempre cubre los grupos con bandas
    first = phase + pitch * np.ceil((gx0 + pitch * 0.5 - phase) / pitch)
    ks = np.arange(0, int(np.floor((gx1 - pitch * 0.5 - first) / pitch)) + 1)
    grid = [float(first + k * pitch) for k in ks]
    for c in centers:  # garantizar un carril por cada grupo con bandas
        if not grid or min(abs(c - g) for g in grid) > 0.5 * pitch:
            grid.append(float(phase + pitch * round((c - phase) / pitch)))
    grid = sorted(set(round(g, 1) for g in grid))
    edges = [grid[0] - pitch / 2] + [(a + b) / 2 for a, b in zip(grid, grid[1:], strict=False)] + [grid[-1] + pitch / 2]
    return LaneGrid(grid, pitch, edges, source)


def _grid_from_centers(centers: list[float], pitch: float, source: str) -> LaneGrid:
    edges = [centers[0] - pitch / 2] + [(a + b) / 2 for a, b in zip(centers, centers[1:], strict=False)]
    edges.append(centers[-1] + pitch / 2)
    return LaneGrid(centers, pitch, edges, source)


def with_lane_count(grid: LaneGrid, comps: list[Component], n: int, image_width: int) -> LaneGrid:
    """Ajusta la rejilla a exactamente `n` carriles (guía «Esperados» del analista, RF-11).

    Con carriles de más se conserva la ventana de `n` consecutivos que cubre más área de bandas;
    con carriles de menos se añaden en el extremo con más espacio en la imagen, al mismo paso.
    """
    centers = list(grid.centers)
    if n < 1 or len(centers) == n:
        return grid
    if len(centers) > n:
        def covered(start: int) -> float:
            lo, hi = grid.edges[start], grid.edges[start + n]
            return sum(c.area for c in comps if lo <= c.cx < hi)
        best = max(range(len(centers) - n + 1), key=lambda s: (covered(s), -abs(s - (len(centers) - n) / 2)))
        centers = centers[best:best + n]
    else:
        while len(centers) < n:
            left_room, right_room = centers[0], image_width - centers[-1]
            if left_room >= right_room:
                centers.insert(0, centers[0] - grid.pitch)
            else:
                centers.append(centers[-1] + grid.pitch)
    return _grid_from_centers(centers, grid.pitch, grid.source)


def gel_top_row(gray: np.ndarray) -> int:
    """Primera fila donde empieza el gel (la media de fila supera claramente al fondo)."""
    rows = ndimage.uniform_filter1d(gray.mean(axis=1), 9)
    lo, hi = float(np.percentile(rows, 5)), float(np.percentile(rows, 95))
    if hi - lo < 1e-4:
        return 0
    on = np.where(rows > lo + 0.35 * (hi - lo))[0]
    return int(on[0]) if len(on) else 0


def assign_to_grid(comps: list[Component], grid: LaneGrid) -> list[list[Component]]:
    """Reparte las componentes en los carriles de la rejilla (por centro)."""
    lanes: list[list[Component]] = [[] for _ in grid.centers]
    for c in comps:
        k = int(np.argmin([abs(c.cx - g) for g in grid.centers]))
        lanes[k].append(c)
    return lanes


def merge_split_bands(comps: list[Component]) -> list[Component]:
    """Une componentes de un mismo carril que se solapan en vertical (una banda partida en trozos)."""
    out: list[Component] = []
    for c in sorted(comps, key=lambda m: m.y0):
        if out and c.y0 <= out[-1].y1 + 2:
            p = out[-1]
            out[-1] = Component(min(p.x0, c.x0), max(p.x1, c.x1), p.y0, max(p.y1, c.y1), p.area + c.area,
                                (p.conf * p.area + c.conf * c.area) / (p.area + c.area))
        else:
            out.append(c)
    return out


def drop_well_row(lanes: list[list[Component]], gel_top: float, max_below_top: float,
                  min_lanes: int = 6, frac: float = 0.6) -> list[list[Component]]:
    """Quita la fila de pocillos si la máscara también la marcó como bandas (p. ej. ranuras muy claras).

    Se considera fila de pocillos la más alta cuando aparece, casi a la misma altura, en al menos
    `frac` de los carriles con bandas (y en `min_lanes` o más), está por encima de todo lo demás y
    queda a no más de `max_below_top` px del borde superior del gel (`gel_top`). Sin esta última
    condición se borrarían bandas reales alineadas (p. ej. un mismo amplicón en todos los carriles).
    """
    tops = [(i, min(lane, key=lambda m: m.y0)) for i, lane in enumerate(lanes) if lane]
    if len(tops) < min_lanes:
        return lanes
    ys = np.array([t[1].y0 for t in tops], dtype=float)
    med = float(np.median(ys))
    aligned = [i for (i, t) in tops if abs(t.y0 - med) <= 25 and (t.y1 - t.y0) <= 45]
    if len(aligned) < max(min_lanes, int(frac * len(tops))):
        return lanes
    # debe ser realmente la fila más alta de todo el gel
    if any(m.y0 < med - 25 for lane in lanes for m in lane):
        return lanes
    if med - gel_top > max_below_top:  # lejos del borde del gel: son bandas, no pocillos
        return lanes
    out = []
    for i, lane in enumerate(lanes):
        if i in aligned:
            top = min(lane, key=lambda m: m.y0)
            lane = [m for m in lane if m is not top]
        out.append(lane)
    return out
