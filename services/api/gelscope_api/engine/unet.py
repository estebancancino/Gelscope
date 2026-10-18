"""UNetEngine: U-Net ResNet-18 (1 canal, 2 clases) con inferencia por mosaicos.

Los pesos se cargan desde MODEL_PATH (ver services/api/README.md). PyTorch y
segmentation-models-pytorch se importan solo al cargar el modelo, de modo que la API
funciona sin ellos usando ClassicEngine.
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import numpy as np
from scipy import ndimage

from ..schemas import AnalysisResult, ModelInfo, Spec
from .base import Engine, EngineError, JobCancelled
from .classic import prepare
from .common import RawBand, RawLane, assemble
from .imageio import load_gray
from .quality import check_image_quality
from .tiling import predict_tiled

Predictor = Callable[[np.ndarray], np.ndarray]
MIN_AREA = 20
MASK_THRESHOLD = 0.5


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


def load_torch_predictor(model_path: Path) -> Predictor:
    """Carga la U-Net ResNet-18 y devuelve una función mosaico -> probabilidad de banda."""
    import segmentation_models_pytorch as smp
    import torch

    model = smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=2)
    # weights_only=False: los checkpoints de GelGenie incluyen el optimizador; el archivo es local
    state = torch.load(model_path, map_location="cpu", weights_only=False)
    model.load_state_dict(extract_state_dict(state))
    model.eval()
    torch.set_num_threads(max(1, torch.get_num_threads()))

    def predict(tile: np.ndarray) -> np.ndarray:
        h, w = tile.shape
        ph, pw = (-h) % 32, (-w) % 32  # la U-Net exige múltiplos de 32
        x = torch.from_numpy(np.pad(tile, ((0, ph), (0, pw)), mode="reflect")[None, None])
        with torch.inference_mode():
            prob = torch.softmax(model(x), dim=1)[0, 1].numpy()
        return prob[:h, :w]

    return predict


def raw_lanes_from_mask(prob: np.ndarray, spec: Spec | None, ox: int, oy: int
                        ) -> list[RawLane]:
    """Obtiene carriles y bandas de la máscara: componentes conexos agrupados por columna."""
    h, w = prob.shape
    labels, n = ndimage.label(prob >= MASK_THRESHOLD)
    comps = []
    for i, sl in enumerate(ndimage.find_objects(labels), 1):
        if sl is None:
            continue
        area = int((labels[sl] == i).sum())
        if area < MIN_AREA:
            continue
        ys, xs = sl
        conf = float(prob[sl][labels[sl] == i].mean())
        comps.append((xs.start, xs.stop, ys.start, ys.stop, conf))
    if not comps and not (spec and spec.laneSeparatorsX):
        raise EngineError("El modelo no detectó bandas ni carriles")

    if spec is not None and spec.laneSeparatorsX:
        seps = sorted(s - ox for s in spec.laneSeparatorsX if 0 < s - ox < w)
        edges = [0, *seps, w]
        spans = list(zip(edges, edges[1:], strict=False))
        groups = [[c for c in comps if a <= (c[0] + c[1]) / 2 < b] for a, b in spans]
    else:
        comps.sort(key=lambda c: c[0] + c[1])
        med_w = float(np.median([c[1] - c[0] for c in comps]))
        groups: list[list] = []
        for c in comps:
            cx = (c[0] + c[1]) / 2
            if groups and cx - np.mean([(g[0] + g[1]) / 2 for g in groups[-1]]) <= 0.6 * med_w:
                groups[-1].append(c)
            else:
                groups.append([c])
        centers = [np.mean([(c[0] + c[1]) / 2 for c in g]) for g in groups]
        mids = [(a + b) / 2 for a, b in zip(centers, centers[1:], strict=False)]
        pitch = float(np.median(np.diff(centers))) if len(centers) > 1 else w / 2
        edges = [max(0.0, centers[0] - pitch / 2), *mids, min(float(w), centers[-1] + pitch / 2)]
        spans = list(zip(edges, edges[1:], strict=False))

    lanes = []
    for i, ((a, b), g) in enumerate(zip(spans, groups, strict=True), 1):
        lane = RawLane(index=i, x0=int(a) + ox, x1=int(b) + ox, y0=oy, y1=oy + h,
                       confidence=float(np.mean([c[4] for c in g])) if g else 0.8)
        for x0, x1, y0, y1, conf in sorted(g, key=lambda c: c[2]):
            lane.bands.append(RawBand(x0=x0 + ox, x1=x1 + ox, y0=oy + y0, y1=oy + y1,
                                      y_center=oy + (y0 + y1) / 2, confidence=conf))
        lanes.append(lane)
    return lanes


class UNetEngine(Engine):
    name = "gelscope-unet"

    def __init__(self, model_path: Path, predictor: Predictor | None = None,
                 version: str | None = None):
        self.model_path = Path(model_path)
        self.version = version or self.model_path.stem
        self._predict = predictor or load_torch_predictor(self.model_path)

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
        lanes = raw_lanes_from_mask(prob, spec, ox, oy)
        types = {ln.index: ln.type for ln in (spec.lanes or [])} if spec else {}
        for ln in lanes:
            ln.type = types.get(ln.index, "marker" if (ln.index == 1 and spec and spec.marker)
                                else "sample")
            if ln.type in ("excluded", "empty") or task == "lanes":
                ln.bands = []
        on_progress("molecular_weight", 0.75)
        warnings = check_image_quality(img, lanes)
        return assemble(lanes, spec, task, img.width, img.height,
                        ModelInfo(name=self.name, version=self.version), warnings)
