"""Geles sintéticos: carriles y bandas gaussianas sobre fondo con ruido."""
import numpy as np

MARKER_WEIGHTS = [10000, 5000, 3000, 1000, 500]  # de ejemplo, NO REAL


def y_of_weight(w: float, y_top: float = 200.0, per_decade: float = 330.0) -> float:
    """Migración log-lineal: más pesado = más arriba."""
    return y_top + per_decade * (4 - np.log10(w))


def make_gel(width=1600, height=1200, n_lanes=8, bands=None, lane_amp=0.10, noise=0.02,
             seed=0, margin=100, band_sigma=4.0, band_width_frac=0.65):
    """Devuelve (float32 [0,1], centros de carril). *bands*: {carril(0-based): [(y, amp)]}."""
    rng = np.random.default_rng(seed)
    bands = bands or {}
    pitch = (width - 2 * margin) / n_lanes
    centers = [margin + pitch * (i + 0.5) for i in range(n_lanes)]
    xs = np.arange(width, dtype=np.float32)
    ys = np.arange(height, dtype=np.float32)
    img = np.full((height, width), 0.05, np.float32)
    half = pitch * band_width_frac / 2
    for i, cx in enumerate(centers):
        # perfil horizontal casi rectangular con bordes suaves (cuerpo del carril)
        prof = 1 / (1 + np.exp(np.clip((np.abs(xs - cx) - half) / 4, -30, 30)))
        img += lane_amp * np.outer(np.ones(height, np.float32), prof)
        for y, amp in bands.get(i, []):
            g = np.exp(-0.5 * ((ys - y) / band_sigma) ** 2)
            img += amp * np.outer(g, prof).astype(np.float32)
    img += rng.normal(0, noise, img.shape).astype(np.float32)
    return np.clip(img, 0, 1), centers


def standard_gel(**kw):
    """8 carriles: 0 = marcador (5 bandas); 1-5 muestras; 6 sin bandas; 7 muestra."""
    marker = [(y_of_weight(w), 0.9) for w in MARKER_WEIGHTS]
    sample_w = {1: [2000], 2: [4000, 800], 3: [7000], 4: [1500, 600], 5: [3500], 7: [900]}
    bands = {0: marker}
    for lane, ws in sample_w.items():
        bands[lane] = [(y_of_weight(w), 0.6) for w in ws]
    img, centers = make_gel(bands=bands, **kw)
    return img, centers, sample_w


def to_uint16(img):
    return (np.clip(img, 0, 1) * 65535).astype(np.uint16)
