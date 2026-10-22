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
        # Acumula canal por canal: evita materializar una copia float32 de todos los canales.
        gray = arr[..., 0].astype(np.float32)
        gray += arr[..., 1]
        gray += arr[..., 2]
        gray /= 3
        return gray
    while arr.ndim > 2:
        arr = arr[0]
    return arr


class ImageTooBigError(EngineError):
    """La imagen es demasiado grande para decodificarla de forma segura."""


@dataclass(frozen=True)
class ImageHeader:
    """Datos de la cabecera: se leen sin decodificar los píxeles."""

    width: int
    height: int
    decoded_bytes: int  # ancho × alto × canales × bytes por muestra


def probe_image(path: Path) -> ImageHeader:
    """Lee solo la cabecera (dimensiones, canales y profundidad) sin decodificar los píxeles.

    Sirve para rechazar imágenes enormes antes de gastar memoria: un TIFF comprimido de pocos KB
    puede decodificarse a gigabytes. Lanza EngineError si la cabecera es ilegible e
    ImageTooBigError si Pillow la considera una bomba de descompresión.
    """
    try:
        with open(path, "rb") as fh:
            fmt = detect_format(fh.read(16))
        if fmt == "tiff":
            import tifffile
            with tifffile.TiffFile(path) as tf:
                page = tf.pages[0]
                w, h = int(page.imagewidth), int(page.imagelength)
                samples = int(getattr(page, "samplesperpixel", 1) or 1)
                return ImageHeader(w, h, w * h * samples * int(page.dtype.itemsize))
        if fmt in ("png", "jpeg"):
            with Image.open(path) as im:
                w, h = int(im.size[0]), int(im.size[1])
                bands = len(im.getbands())
                per_sample = 2 if im.mode == "I;16" else 4 if im.mode in ("I", "F") else 1
                return ImageHeader(w, h, w * h * bands * per_sample)
    except Image.DecompressionBombError as exc:
        raise ImageTooBigError(str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - el detalle (con rutas) queda solo en el encadenado
        raise EngineError("No se pudo leer la cabecera de la imagen") from exc
    raise EngineError("Formato de imagen no reconocido")


def probe_size(path: Path) -> tuple[int, int]:
    """Ancho y alto desde la cabecera (ver probe_image)."""
    h = probe_image(path)
    return h.width, h.height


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
    except Exception as exc:  # noqa: BLE001 - el detalle (con rutas) queda solo en el encadenado
        raise EngineError("No se pudo leer la imagen") from exc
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
