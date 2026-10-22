"""Fase 2: ClassicEngine, peso molecular, cuestionables, calidad y mosaicos.

Cubre RF-08 a RF-15, RF-10 y SRS 3.4.
"""
import numpy as np
import pytest
import tifffile
from PIL import Image
from scipy import ndimage
from synth import MARKER_WEIGHTS, make_gel, standard_gel, to_uint16, y_of_weight

from gelscope_api.engine.base import JobCancelled
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.engine.common import RawBand, RawLane, fit_marker
from gelscope_api.engine.imageio import load_gray
from gelscope_api.schemas import Marker, Spec

MARKER = {"name": "Marcador de ejemplo (NO REAL)", "unit": "bp", "weights": MARKER_WEIGHTS}
NOOP = lambda *_: None  # noqa: E731
NEVER = lambda: False  # noqa: E731


def save_png16(img, path):
    Image.fromarray(to_uint16(img)).save(path)
    return path


def run(path, spec=None, task="full", engine=None, cancelled=NEVER):
    engine = engine or ClassicEngine()
    return engine.analyze(path, spec, task, NOOP, cancelled)


def spec(**kw):
    base = {"bandThreshold": 0.2, "questionableThreshold": 0.7, "marker": MARKER,
            "lanes": [{"index": 1, "type": "marker"}]}
    base.update(kw)
    return Spec.model_validate(base)


@pytest.fixture(scope="module")
def gel(tmp_path_factory):
    img, centers, sample_w = standard_gel()
    p = save_png16(img, tmp_path_factory.mktemp("g") / "gel.png")
    return p, centers, sample_w


def test_detecta_carriles_y_bandas(gel):
    path, centers, _ = gel
    res = run(path, spec())
    assert res.summary.laneCount == 8
    counts = [len(ln.bands) for ln in res.lanes]
    assert counts == [5, 1, 2, 1, 2, 1, 0, 1]
    for ln, cx in zip(res.lanes, centers, strict=True):
        assert ln.box.x < cx < ln.box.x + ln.box.width
    assert res.summary.bandCount == 13 and res.summary.markerLaneIndex == 1
    assert res.model.name == "gelscope-classic"


def test_presencia_o_ausencia_por_carril(gel):
    res = run(gel[0], spec(lanes=[{"index": 1, "type": "marker"}, {"index": 4, "type": "empty"},
                                  {"index": 5, "type": "excluded"}]))
    signals = [ln.signal for ln in res.lanes]
    assert signals == ["present", "present", "present", "empty", "excluded", "present",
                       "absent", "present"]
    assert res.lanes[3].bands == [] and res.lanes[4].bands == []


def test_peso_molecular_error_menor_15_por_ciento(gel):
    path, _, sample_w = gel
    res = run(path, spec())
    assert not res.warnings
    for lane_no, weights in sample_w.items():
        bands = res.lanes[lane_no].bands
        assert len(bands) == len(weights)
        for band, true_w in zip(bands, sorted(weights, reverse=True), strict=True):
            est = band.molecularWeight.value
            assert abs(est - true_w) / true_w < 0.15, (lane_no, est, true_w)
            assert band.molecularWeight.unit == "bp"
    marker_vals = [b.molecularWeight.value for b in res.lanes[0].bands]
    assert marker_vals == pytest.approx(MARKER_WEIGHTS)


def test_sin_marcador_valido_peso_nulo_y_advertencia(gel):
    res = run(gel[0], spec(marker=None, lanes=None))
    assert [w.code for w in res.warnings] == ["no_valid_marker"]
    assert all(b.molecularWeight is None for ln in res.lanes for b in ln.bands)
    # marcador declarado pero sin carril de tipo marker
    res = run(gel[0], spec(lanes=[{"index": 1, "type": "sample"}]))
    assert [w.code for w in res.warnings] == ["no_valid_marker"]


def test_cuestionables_por_confianza_baja(tmp_path):
    bands = {0: [(y_of_weight(w), 0.9) for w in MARKER_WEIGHTS],
             1: [(y_of_weight(2000), 0.9)], 2: [(y_of_weight(4000), 0.4)]}  # tenue
    img, _ = make_gel(n_lanes=4, bands=bands)
    res = run(save_png16(img, tmp_path / "g.png"), spec())
    strong, weak = res.lanes[1].bands[0], res.lanes[2].bands[0]
    assert not strong.questionable and strong.reasons == []
    assert weak.questionable and "below_questionable_threshold" in weak.reasons
    assert res.lanes[2].questionable and "low_confidence_band" in res.lanes[2].reasons
    assert res.summary.questionableCount == 1


def test_banda_fuera_del_rango_del_marcador(tmp_path):
    bands = {0: [(y_of_weight(w), 0.9) for w in MARKER_WEIGHTS], 1: [(y_of_weight(200), 0.9)]}
    img, _ = make_gel(n_lanes=3, bands=bands)
    res = run(save_png16(img, tmp_path / "g.png"), spec())
    b = res.lanes[1].bands[0]
    assert b.questionable and "outside_marker_range" in b.reasons
    assert b.molecularWeight is not None


def test_respeta_separadores_y_numero_de_carriles(gel):
    path, centers, _ = gel
    seps = [int((a + b) / 2) for a, b in zip(centers, centers[1:], strict=False)][:2]
    res = run(path, spec(laneSeparatorsX=seps))
    assert res.summary.laneCount == 3 and res.lanes[0].box.x + res.lanes[0].box.width == seps[0]
    res = run(path, spec(laneCount=5))
    assert res.summary.laneCount == 5


def test_zona_de_ruido_se_ignora(tmp_path):
    img, _ = make_gel(n_lanes=4, bands={0: [(y_of_weight(w), 0.9) for w in MARKER_WEIGHTS],
                                        1: [(y_of_weight(2000), 0.8)]})
    ys, xs = np.mgrid[0:1200, 0:1600]
    streak = np.exp(-((ys - 1000) ** 2) / (2 * 6**2)) * ((xs >= 480) & (xs < 640))
    img = np.clip(img + 0.9 * streak, 0, 1)
    p = save_png16(img, tmp_path / "g.png")
    with_noise = run(p, spec())
    assert sum(len(ln.bands) for ln in with_noise.lanes) > 6
    clean = run(p, spec(noiseZone={"x": 480, "y": 940, "width": 160, "height": 120}))
    assert [len(ln.bands) for ln in clean.lanes] == [5, 1, 0, 0]


def test_recorte_y_coordenadas_en_imagen_original(tmp_path):
    gel_img, _, _ = standard_gel()
    canvas = np.full((1500, 2000), 0.05, np.float32)
    canvas[100:1300, 150:1750] = gel_img
    p = save_png16(canvas, tmp_path / "c.png")
    res = run(p, spec(crop={"x": 150, "y": 100, "width": 1600, "height": 1200}))
    assert res.summary.laneCount == 8
    first = res.lanes[0]
    assert first.box.y == 100 and first.box.x >= 150
    assert first.bands[0].box.y >= 100 and 290 < first.bands[0].yCenter < 320
    assert res.image.width == 2000 and res.image.height == 1500


def test_fondo_claro_se_invierte(tmp_path):
    img, _, _ = standard_gel()
    p = save_png16(1.0 - img, tmp_path / "inv.png")
    res = run(p, spec())
    assert [len(ln.bands) for ln in res.lanes] == [5, 1, 2, 1, 2, 1, 0, 1]


def test_rotacion_leve_se_corrige(tmp_path):
    img, _, _ = standard_gel()
    rotated = ndimage.rotate(img, 1.5, reshape=False, order=1, mode="nearest")
    res = run(save_png16(rotated, tmp_path / "r.png"), spec(rotationDeg=-1.5))
    assert [len(ln.bands) for ln in res.lanes] == [5, 1, 2, 1, 2, 1, 0, 1]


@pytest.mark.parametrize("fmt", ["tiff16", "png8", "jpeg"])
def test_formatos_de_entrada(tmp_path, fmt):
    img, _, _ = standard_gel()
    if fmt == "tiff16":
        p = tmp_path / "g.tif"
        tifffile.imwrite(p, to_uint16(img))
    elif fmt == "png8":
        p = tmp_path / "g.png"
        Image.fromarray((img * 255).astype(np.uint8)).save(p)
    else:
        p = tmp_path / "g.jpg"
        Image.fromarray((img * 255).astype(np.uint8)).save(p, quality=95)
    g = load_gray(p)
    assert g.data.shape == (1200, 1600) and 0 <= g.data.min() and g.data.max() <= 1
    res = run(p, spec())
    assert [len(ln.bands) for ln in res.lanes] == [5, 1, 2, 1, 2, 1, 0, 1]


def test_imagen_ilegible(tmp_path):
    from gelscope_api.engine.base import EngineError
    p = tmp_path / "x.bin"
    p.write_bytes(b"\x89PNG\r\n\x1a\nbasura")
    with pytest.raises(EngineError):
        load_gray(p)


def test_advertencias_de_calidad(tmp_path):
    img, _, _ = standard_gel()
    sat = np.clip(img * 4, 0, 1)
    assert "saturated_image" in [w.code for w in run(save_png16(sat, tmp_path / "s.png"),
                                                     spec()).warnings]
    blurred = ndimage.gaussian_filter(img, 14)
    assert "blurry_image" in [w.code for w in run(save_png16(blurred, tmp_path / "b.png"),
                                                  spec()).warnings]
    cut, _ = make_gel(n_lanes=3, bands={0: [(y_of_weight(w), 0.9) for w in MARKER_WEIGHTS],
                                        1: [(1190, 0.9)]})
    res = run(save_png16(cut, tmp_path / "c.png"), spec(bandThreshold=0.1))
    assert "incomplete_gel" in [w.code for w in res.warnings]


def test_task_lanes_no_detecta_bandas(gel):
    res = run(gel[0], spec(), task="lanes")
    assert res.task == "lanes" and res.summary.bandCount == 0
    assert res.summary.laneCount == 8 and res.appliedSpec.laneSeparatorsX


def test_progreso_por_etapas_y_cancelacion(gel):
    seen = []
    ClassicEngine().analyze(gel[0], spec(), "full", lambda s, p: seen.append(s), NEVER)
    assert [s for i, s in enumerate(seen) if s not in seen[:i]] == [
        "preparing", "lanes", "bands", "molecular_weight"]
    with pytest.raises(JobCancelled):
        run(gel[0], spec(), cancelled=lambda: True)


def _lane(*ys):
    return RawLane(1, 0, 10, 0, 100, 1.0, "marker",
                   [RawBand(0, 10, y - 2, y + 2, y, 0.9 - i * 0.01) for i, y in enumerate(ys)])


def test_fit_marker_casos():
    marker = Marker(name="m", unit="bp", weights=[10000, 1000, 100])
    ys = [100 + 100 * (4 - np.log10(w)) for w in (10000, 1000, 100)]
    calib, matched, _ = fit_marker(_lane(*ys), marker)
    assert calib is not None and matched == [0, 1, 2]
    assert calib.predict(ys[0] + 50) == pytest.approx(10 ** 3.5, rel=1e-6)
    # una banda de más: se descartan las menos intensas
    calib, matched, _ = fit_marker(_lane(*ys, 400), marker)
    assert calib is not None and len(matched) == 3
    # falta una banda: ventana contigua de pesos
    calib, _, _ = fit_marker(_lane(ys[1], ys[2], 300 + 100), Marker(
        name="m", unit="bp", weights=[10000, 1000, 100, 10]))
    assert calib is not None
    # bandas que no siguen la escala (orden invertido)
    bad, _, why = fit_marker(_lane(100, 110, 400), marker)
    assert bad is None and why
    assert fit_marker(_lane(100), marker)[0] is None


def test_imagen_de_una_fila_da_error_con_nombre_y_no_excepcion_cruda(tmp_path):
    from gelscope_api.engine.base import EngineError
    from gelscope_api.engine.quality import sharpness_ratio
    assert sharpness_ratio(np.full((1, 40), 0.5, np.float32)) == 0.0
    assert sharpness_ratio(np.full((40, 1), 0.5, np.float32)) == 0.0
    p = tmp_path / "fila.png"
    Image.fromarray((np.linspace(0, 255, 300)[None, :]).astype(np.uint8)).save(p)
    with pytest.raises(EngineError):
        run(p, spec())
