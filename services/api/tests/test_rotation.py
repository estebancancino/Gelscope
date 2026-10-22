"""Rotación: las coordenadas devueltas están en la imagen original (RF-10, D-74)."""
import math

import numpy as np
import pytest
from conftest import SPEC
from synth import MARKER_WEIGHTS, standard_gel, to_uint16

from gelscope_api.engine import rotation as R
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.engine.common import RawBand, RawLane
from gelscope_api.engine.unet import UNetEngine
from gelscope_api.schemas import Spec

MARKER = {"name": "ej", "unit": "bp", "weights": MARKER_WEIGHTS}


def make_spec(**kw):
    return Spec.model_validate({"bandThreshold": 0.2, "questionableThreshold": 0.7, "marker": MARKER,
                                "lanes": [{"index": 1, "type": "marker"}], **kw})


def fake_predictor(tile):
    return (tile > 0.45).astype(np.float32) * 0.95


def _save(img, path):
    from PIL import Image
    Image.fromarray(to_uint16(img)).save(path)
    return path


def forward(x, y, w, h, deg):
    """Imagen sin inclinar -> foto girada con ndimage.rotate(deg) (inversa de unrotate_point)."""
    t, cx, cy = math.radians(deg), (w - 1) / 2, (h - 1) / 2
    dx, dy = x - cx, y - cy
    return cx + dx * math.cos(t) + dy * math.sin(t), cy - dx * math.sin(t) + dy * math.cos(t)


def test_unrotate_point_es_la_inversa_del_giro_de_scipy():
    for deg in (5, -7, 20):
        for x, y in ((450, 100), (50, 350), (300, 200)):
            fx, fy = forward(x, y, 600, 400, deg)
            bx, by = R.unrotate_point(fx, fy, 600, 400, deg)
            assert (bx, by) == pytest.approx((x, y), abs=1e-6)


def test_separadores_y_carriles_son_inversos_en_la_fila_central():
    for deg in (3, -12):
        x = 410.0
        assert R.lane_x_to_original(R.separator_to_rotated(x, 800, deg), 800, deg) == pytest.approx(x)


def test_sin_rotacion_no_cambia_nada():
    lane = RawLane(1, 10, 50, 0, 100, 0.9, bands=[RawBand(12, 48, 20.0, 30.0, 25.0, 0.9)])
    R.unrotate_lanes([lane], 100, 100, 0.0, 0, 0)
    assert (lane.x0, lane.x1, lane.bands[0].y_center) == (10, 50, 25.0)


@pytest.mark.parametrize("engine_factory", [ClassicEngine, lambda: UNetEngine("pesos.pt", predictor=fake_predictor)],
                         ids=["classic", "unet"])
@pytest.mark.parametrize("deg", [4.0, -6.0])
def test_con_rotacion_las_cajas_quedan_sobre_la_foto_original(tmp_path, engine_factory, deg):
    from scipy import ndimage
    img, _, _ = standard_gel()
    h, w = img.shape
    ref = engine_factory().analyze(_save(img, tmp_path / "ref.png"), make_spec(), "full",
                                   lambda *_: None, lambda: False)
    tilted = ndimage.rotate(img, deg, reshape=False, order=1, mode="nearest")
    got = engine_factory().analyze(_save(tilted, tmp_path / "tilted.png"), make_spec(rotationDeg=-deg),
                                   "full", lambda *_: None, lambda: False)
    assert [len(ln.bands) for ln in got.lanes] == [len(ln.bands) for ln in ref.lanes]
    cx = (w - 1) / 2
    c = math.cos(math.radians(deg))
    for lr, lg in zip(ref.lanes, got.lanes, strict=True):
        # centro de la franja: donde la tira inclinada cruza la fila central
        expected_x = cx + ((lr.box.x + lr.box.width / 2) - cx) / c
        assert lg.box.x + lg.box.width / 2 == pytest.approx(expected_x, abs=12)
        for br, bg in zip(lr.bands, lg.bands, strict=True):
            ex, ey = forward(br.box.x + br.box.width / 2, br.yCenter, w, h, deg)
            assert bg.box.x + bg.box.width / 2 == pytest.approx(ex, abs=15)
            assert bg.yCenter == pytest.approx(ey, abs=8)


def test_separadores_con_rotacion_se_aplican_en_el_marco_enderezado():
    spec = Spec(**{**SPEC, "rotationDeg": 10.0, "laneSeparatorsX": [400]})
    assert R.crop_separators(spec, 0, 800) == [round(R.separator_to_rotated(400, 800, 10.0))]
    assert R.crop_separators(Spec(**{**SPEC, "laneSeparatorsX": [0, 400, 800, 400]}), 0, 800) == [400]
