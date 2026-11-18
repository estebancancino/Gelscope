"""UNetEngine: U-Net ResNet-18 (1 canal, 2 clases) con inferencia por mosaicos.

Los pesos se cargan desde MODEL_PATH (ver services/api/README.md). PyTorch y
segmentation-models-pytorch se importan solo al cargar el modelo, de modo que la API
funciona sin ellos usando ClassicEngine.
"""
from __future__ import annotations

import hashlib
import logging
import pickle
from collections.abc import Callable
from pathlib import Path

import numpy as np

from ..schemas import AnalysisResult, ModelInfo, Spec
from . import lanes as lanes_mod
from .base import Engine, EngineError, JobCancelled
from .classic import prepare
from .common import RawBand, RawLane, assemble
from .imageio import load_gray
from .quality import check_image_quality
from .rotation import crop_separators, unrotate_lanes
from .tiling import predict_tiled

log = logging.getLogger("gelscope.engine")
Predictor = Callable[[np.ndarray], np.ndarray]
MASK_THRESHOLD = 0.5
WELL_ROW_MAX_FRAC = 0.08  # los pocillos quedan a menos de esta fracción de la altura del borde


def extract_state_dict(state: object) -> dict:
    """state_dict de la red a partir de un archivo de pesos.

    Los checkpoints de GelGenie guardan `{"network", "optimizer", "scheduler", "epoch"}`; otros
    formatos usan `model_state_dict`/`state_dict` o el state_dict directo.
    """
    if isinstance(state, dict):
        for key in ("network", "model_state_dict", "state_dict"):
            if isinstance(state.get(key), dict):
                return state[key]
        return state
    raise ValueError("El archivo de pesos no contiene un state_dict")


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_checkpoint(model_path: Path, sha256: str | None = None, allow_unsafe: bool = False):
    """Lee el archivo de pesos sin ejecutar código (RNF-SEG).

    Un `.pth` es un pickle: cargarlo con `weights_only=False` ejecuta código arbitrario. Por
    defecto se usa `weights_only=True`, que acepta tensores y los contenedores de un checkpoint
    de GelGenie. Solo con `allow_unsafe` (MODEL_ALLOW_UNSAFE_PICKLE=1) se permite el pickle
    completo, y entonces conviene fijar `sha256` (MODEL_SHA256). Si `sha256` está definido se
    verifica antes de abrir el archivo.
    """
    import torch

    if sha256 and file_sha256(model_path) != sha256.lower():
        raise EngineError("El SHA-256 del archivo de pesos no coincide con MODEL_SHA256")
    try:
        return torch.load(model_path, map_location="cpu", weights_only=True)
    except pickle.UnpicklingError as exc:
        # el mensaje de torch menciona weights_only siempre; solo «Unsupported global» indica
        # código en el pickle (un archivo corrupto da «Unsupported operand»)
        if "Unsupported global" not in str(exc):
            raise EngineError(
                "El archivo de pesos está corrupto o no es un archivo de PyTorch") from exc
        if not allow_unsafe:
            raise EngineError(
                "El archivo de pesos requiere pickle completo (posible ejecución de código); "
                "no se carga. Convierta los pesos a un state_dict o defina "
                "MODEL_ALLOW_UNSAFE_PICKLE=1 solo si confía en el archivo") from exc
    return torch.load(model_path, map_location="cpu", weights_only=False)  # noqa: S614


def load_torch_predictor(model_path: Path, sha256: str | None = None,
                         allow_unsafe: bool = False) -> Predictor:
    """Carga la U-Net ResNet-18 y devuelve una función mosaico -> probabilidad de banda."""
    import segmentation_models_pytorch as smp
    import torch

    model = smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=2)
    state = load_checkpoint(model_path, sha256, allow_unsafe)
    model.load_state_dict(extract_state_dict(state))
    model.eval()

    def predict(tile: np.ndarray) -> np.ndarray:
        h, w = tile.shape
        ph, pw = (-h) % 32, (-w) % 32  # la U-Net exige múltiplos de 32
        x = torch.from_numpy(np.pad(tile, ((0, ph), (0, pw)), mode="reflect")[None, None])
        with torch.inference_mode():
            prob = torch.softmax(model(x), dim=1)[0, 1].numpy()
        return prob[:h, :w]

    return predict


def raw_lanes_from_mask(prob: np.ndarray, spec: Spec | None, ox: int, oy: int,
                        gray: np.ndarray | None = None) -> list[RawLane]:
    """Carriles y bandas a partir de la máscara de bandas (RF-08, RF-12, RF-13).

    Con `spec.laneSeparatorsX` se respetan los separadores del analista. Si no, los carriles se
    infieren con una rejilla regular (ver `lanes.py`): las bandas se agrupan por solapamiento
    horizontal, se estima el paso entre carriles y la rejilla se extiende hasta los bordes del gel,
    de modo que los carriles vacíos también existen. `gray` (imagen preparada) permite recuperar el
    ancho real de bandas que la U-Net solo marcó en el borde.
    """
    h, w = prob.shape
    comps = lanes_mod.components_from_mask(prob, MASK_THRESHOLD)
    has_seps = bool(spec and spec.laneSeparatorsX)
    if not comps and not has_seps:
        raise EngineError("El modelo no detectó bandas ni carriles")
    if gray is not None:
        comps = lanes_mod.grow_components(comps, gray)

    if has_seps:
        seps = crop_separators(spec, ox, w)
        edges = [0.0, *map(float, seps), float(w)]
        by_lane: list[list[lanes_mod.Component]] = [
            [c for c in comps if a <= c.cx < b] for a, b in zip(edges, edges[1:], strict=False)]
    else:
        grid = lanes_mod.build_grid(comps, gray if gray is not None else prob, w,
                                    wells_gray=gray)
        if grid is None:
            raise EngineError("No se pudieron inferir los carriles")
        if spec is not None and spec.laneCount:
            grid = lanes_mod.with_lane_count(grid, comps, spec.laneCount, w)
            # las bandas fuera de los carriles pedidos no se reparten en los extremos
            comps = [c for c in comps if grid.edges[0] <= c.cx < grid.edges[-1]]
        edges = [max(0.0, grid.edges[0]), *grid.edges[1:-1], min(float(w), grid.edges[-1])]
        by_lane = lanes_mod.assign_to_grid(comps, grid)
    by_lane = [lanes_mod.merge_split_bands(x) for x in by_lane]
    if gray is not None:  # sin la imagen no hay forma de saber si la fila está en el borde del gel
        top = lanes_mod.gel_top_row(gray)
        before = sum(len(x) for x in by_lane)
        by_lane = lanes_mod.drop_well_row(by_lane, top, WELL_ROW_MAX_FRAC * h)
        dropped = before - sum(len(x) for x in by_lane)
        if dropped:  # el contrato no tiene código de aviso para esto: queda en el registro
            log.info("fila de pocillos descartada: %d detecciones junto al borde superior", dropped)

    lanes = []
    spans = list(zip(edges, edges[1:], strict=False))
    for i, ((a, b), g) in enumerate(zip(spans, by_lane, strict=True), 1):
        lane = RawLane(index=i, x0=int(a) + ox, x1=int(b) + ox, y0=oy, y1=oy + h,
                       confidence=float(np.mean([c.conf for c in g])) if g else 0.8)
        for c in sorted(g, key=lambda m: m.y0):
            lane.bands.append(RawBand(x0=c.x0 + ox, x1=c.x1 + ox, y0=oy + c.y0, y1=oy + c.y1,
                                      y_center=oy + (c.y0 + c.y1) / 2, confidence=c.conf))
        lanes.append(lane)
    return lanes


class UNetEngine(Engine):
    name = "gelscope-unet"

    def __init__(self, model_path: Path, predictor: Predictor | None = None,
                 version: str | None = None, sha256: str | None = None,
                 allow_unsafe: bool = False):
        self.model_path = Path(model_path)
        self.version = version or self.model_path.stem
        self._predict = predictor or load_torch_predictor(self.model_path, sha256, allow_unsafe)

    def analyze(self, image: Path, spec: Spec | None, task: str,
                on_progress: Callable[[str, float], None],
                is_cancelled: Callable[[], bool]) -> AnalysisResult:
        on_progress("preparing", 0.0)
        img = load_gray(image)
        data, ox, oy = prepare(img, spec)
        on_progress("lanes", 0.2)
        prob = predict_tiled(data, self._predict, is_cancelled,
                             lambda f: on_progress("lanes" if f < 0.5 else "bands", 0.2 + 0.5 * f))
        if is_cancelled():
            raise JobCancelled
        lanes = raw_lanes_from_mask(prob, spec, ox, oy, gray=data)
        types = {ln.index: ln.type for ln in (spec.lanes or [])} if spec else {}
        for ln in lanes:
            ln.type = types.get(ln.index, "marker" if (ln.index == 1 and spec and spec.marker)
                                else "sample")
            if ln.type in ("excluded", "empty") or task == "lanes":
                ln.bands = []
        on_progress("molecular_weight", 0.75)
        rot = spec.rotationDeg if spec else 0.0
        unrotate_lanes(lanes, data.shape[1], data.shape[0], rot, ox, oy)
        warnings = check_image_quality(img, lanes)
        return assemble(lanes, spec, task, img.width, img.height,
                        ModelInfo(name=self.name, version=self.version), warnings)
