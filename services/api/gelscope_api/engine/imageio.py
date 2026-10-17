"""Lectura de imágenes (TIFF 8/16 bits, PNG, JPEG) a escala de grises normalizada (RF-10)."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from ..temp_store import detect_format
from .base import EngineError

Image.MAX_IMAGE_PIXELS = 200_000_000  # protección contra bombas de descompresión


@dataclass
class GrayImage:
    """Imagen en float32 [0, 1]; `saturated` es la fracción de píxeles en el máximo."""

    data: np.ndarray
    saturated: float

    @property
    def height(self) -> int:
        return self.data.shape[0]

    @property
    def width(self) -> int:
        return self.data.shape[1]


def _to_gray(arr: np.ndarray) -> np.ndarray:
    if arr.ndim == 3 and arr.shape[-1] in (3, 4):
        return arr[..., :3].astype(np.float32).mean(axis=-1)
    while arr.ndim > 2:
        arr = arr[0]
    return arr


def probe_size(path: Path) -> tuple[int, int]:
    """Lee solo las dimensiones (ancho, alto) sin decodificar los píxeles.

    Lanza EngineError si la cabecera es ilegible. Sirve para rechazar imágenes enormes
    (TIFF comprimidos de pocos KB) antes de gastar memoria.
    """
    try:
        with open(path, "rb") as fh:
            fmt = detect_format(fh.read(16))
        if fmt == "tiff":
            import tifffile
            with tifffile.TiffFile(path) as tf:
                page = tf.pages[0]
                return int(page.imagewidth), int(page.imagelength)
        if fmt in ("png", "jpeg"):
            with Image.open(path) as im:
                return int(im.size[0]), int(im.size[1])
    except Exception as exc:  # noqa: BLE001
        raise EngineError(f"No se pudo leer la cabecera de la imagen: {exc}") from exc
    raise EngineError("Formato de imagen no reconocido")


def load_gray(path: Path) -> GrayImage:
    """Lee la imagen y normaliza 8/16 bits a [0, 1]. Lanza EngineError si es ilegible."""
    try:
        with open(path, "rb") as fh:
            fmt = detect_format(fh.read(16))
        if fmt == "tiff":
            import tifffile
            raw = _to_gray(tifffile.imread(path, key=0))  # solo la primera página
        elif fmt in ("png", "jpeg"):
            with Image.open(path) as im:
                raw = np.array(im if im.mode in ("I;16", "I", "F", "L") else im.convert("L"))
        else:
            raise EngineError("Formato de imagen no reconocido")
    except EngineError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise EngineError(f"No se pudo leer la imagen: {exc}") from exc
    if raw.ndim != 2 or raw.size == 0:
        raise EngineError("La imagen no tiene dimensiones válidas")
    top = float(raw.max())
    saturated = float((raw >= top).mean()) if top > 0 else 0.0
    if raw.dtype == np.uint8:
        scale = 255.0
    elif raw.dtype == np.uint16:
        scale = 65535.0
    else:  # int32/float: se normaliza por rango
        raw = raw.astype(np.float32)
        raw = raw - raw.min()
        scale = float(raw.max()) or 1.0
    return GrayImage((raw.astype(np.float32) / scale).clip(0, 1), saturated)
