"""Mosaicos (1024 px, solape 64) y UNetEngine con predictor inyectado."""
import numpy as np
import pytest
from synth import MARKER_WEIGHTS, standard_gel, to_uint16

from gelscope_api.config import Settings
from gelscope_api.engine.base import JobCancelled
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.engine.tiling import iter_tiles, predict_tiled
from gelscope_api.engine.unet import UNetEngine, raw_lanes_from_mask
from gelscope_api.main import build_engine
from gelscope_api.schemas import Spec


@pytest.mark.parametrize("shape", [(500, 700), (1024, 1024), (2500, 3100), (1100, 5000)])
def test_mosaicos_cubren_la_imagen_con_solape(shape):
    h, w = shape
    cover = np.zeros(shape, np.int32)
    for y0, y1, x0, x1 in iter_tiles(h, w):
        assert y1 - y0 <= 1024 and x1 - x0 <= 1024
        cover[y0:y1, x0:x1] += 1
    assert cover.min() >= 1
    if h > 1024:
        assert cover.max() >= 2  # hay solape


def test_predict_tiled_es_identidad_y_cancela():
    img = np.random.default_rng(0).random((1500, 1300), dtype=np.float32)
    out = predict_tiled(img, lambda t: t.copy(), lambda: False)
    assert np.allclose(out, img)
    calls = []
    with pytest.raises(JobCancelled):
        predict_tiled(img, lambda t: t, lambda: bool(calls) or calls.append(1))


@pytest.fixture(scope="module")
def gel_png(tmp_path_factory):
    from PIL import Image
    img, _, _ = standard_gel()
    p = tmp_path_factory.mktemp("u") / "gel.png"
    Image.fromarray(to_uint16(img)).save(p)
    return p, img


def fake_predictor(tile):  # "modelo": bandas = píxeles brillantes sobre el cuerpo del carril
    return (tile > 0.45).astype(np.float32) * 0.95


def test_unet_engine_con_predictor_inyectado(gel_png):
    path, _ = gel_png
    eng = UNetEngine(path.with_name("pesos.pt"), predictor=fake_predictor)
    spec = Spec.model_validate({
        "bandThreshold": 0.2, "questionableThreshold": 0.7,
        "marker": {"name": "ej", "unit": "bp", "weights": MARKER_WEIGHTS},
        "lanes": [{"index": 1, "type": "marker"}]})
    res = eng.analyze(path, spec, "full", lambda *_: None, lambda: False)
    assert res.model.name == "gelscope-unet"
    # La rejilla de carriles conserva el carril sin bandas (el 7.º): 8 carriles, uno vacío
    assert [len(ln.bands) for ln in res.lanes] == [5, 1, 2, 1, 2, 1, 0, 1]
    assert res.lanes[0].bands[0].molecularWeight.value == pytest.approx(10000)


def test_mascara_con_separadores_conserva_carril_vacio():
    prob = np.zeros((200, 300), np.float32)
    prob[50:60, 20:80] = 0.9
    prob[120:130, 220:280] = 0.9
    spec = Spec(bandThreshold=0.5, questionableThreshold=0.7, laneSeparatorsX=[100, 200])
    lanes = raw_lanes_from_mask(prob, spec, 0, 0)
    assert [len(ln.bands) for ln in lanes] == [1, 0, 1]


def test_motor_por_defecto_y_respaldo_sin_pesos(tmp_path):
    s = Settings(home=tmp_path, engine="auto")
    assert isinstance(build_engine(s), ClassicEngine)
    s = Settings(home=tmp_path, engine="auto", model_path=str(tmp_path / "no_existe.pt"))
    assert isinstance(build_engine(s), ClassicEngine)
    bad = tmp_path / "malo.pt"
    bad.write_bytes(b"no son pesos")
    s = Settings(home=tmp_path, engine="auto", model_path=str(bad))
    assert isinstance(build_engine(s), ClassicEngine)  # sin torch o pesos inválidos


def test_api_con_classic_engine_de_punta_a_punta(make_client, gel_png):
    """POST real -> ClassicEngine -> resultado con peso molecular (RF-06, RF-14)."""
    import hashlib
    import json

    from conftest import wait_state
    path, _ = gel_png
    data = path.read_bytes()
    spec = {"bandThreshold": 0.2, "questionableThreshold": 0.7,
            "marker": {"name": "ej", "unit": "bp", "weights": MARKER_WEIGHTS},
            "lanes": [{"index": 1, "type": "marker"}]}
    meta = {"imageSha256": hashlib.sha256(data).hexdigest(), "format": "png", "width": 1600,
            "height": 1200, "clientVersion": "test"}
    c = make_client(ClassicEngine())
    job = "5b8f3c2e-0000-4000-8000-000000000001"
    r = c.post("/v1/jobs", data={"jobId": job, "task": "full", "metadata": json.dumps(meta),
                                 "spec": json.dumps(spec)},
               files={"image": ("gel.png", data, "image/png")})
    assert r.status_code == 202
    wait_state(c, job, {"completed"}, timeout=60)
    body = c.get(f"/v1/jobs/{job}/result").json()
    assert body["model"]["name"] == "gelscope-classic" and body["summary"]["laneCount"] == 8
    assert body["lanes"][1]["bands"][0]["molecularWeight"]["unit"] == "bp"
    c.delete(f"/v1/jobs/{job}")
    assert not list(c.settings.tmp_dir.iterdir())


def test_extract_state_dict_acepta_checkpoints_de_gelgenie_y_otros_formatos():
    """Los checkpoints de GelGenie guardan {'network', 'optimizer', 'scheduler', 'epoch'}."""
    from gelscope_api.engine.unet import extract_state_dict
    weights = {"encoder.conv1.weight": 1}
    assert extract_state_dict({"network": weights, "optimizer": {}, "epoch": 579}) is weights
    assert extract_state_dict({"model_state_dict": weights}) is weights
    assert extract_state_dict({"state_dict": weights}) is weights
    assert extract_state_dict(weights) is weights
    with pytest.raises(ValueError):
        extract_state_dict(object())
