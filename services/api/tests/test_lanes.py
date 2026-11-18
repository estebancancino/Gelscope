"""Rejilla de carriles a partir de la máscara de bandas y los pocillos (RF-08, RF-09)."""
import numpy as np
import pytest

from gelscope_api.engine import lanes as L
from gelscope_api.schemas import Spec


def comp(x0, x1, y0=100, y1=110, area=None, conf=0.9):
    return L.Component(x0, x1, y0, y1, area or (x1 - x0) * (y1 - y0), conf)


def test_estimate_pitch_no_confunde_submultiplos():
    centers = [100, 200, 300, 500]  # un carril vacío entre 300 y 500
    assert L.estimate_pitch(centers, 1500, band_width=80) == pytest.approx(100, abs=2)
    # el paso nunca baja de 1,05 veces el ancho de banda (un submúltiplo también encajaría)
    assert L.estimate_pitch([100, 205, 297, 500], 1500, band_width=90) >= 1.05 * 90
    assert L.estimate_pitch([100], 1500, band_width=80) is None


def test_refine_pitch_afina_con_minimos_cuadrados():
    true_pitch, x0 = 123.0, 200.0
    ks = [0, 1, 2, 4, 6]
    centers = [x0 + k * true_pitch + d for k, d in zip(ks, [3, -4, 2, -2, 4], strict=True)]
    pitch, phase = L.refine_pitch(centers, [100] * 5, 118.0, 200.0)
    assert pitch == pytest.approx(123, abs=1.5)
    assert phase == pytest.approx(200 % pitch, abs=6)
    # con menos de 3 carriles distintos no se toca
    assert L.refine_pitch([100, 220], [1, 1], 120.0, 100.0) == (120.0, 100.0)


def test_group_by_lane_une_por_solapamiento_y_no_por_centro():
    bands = [comp(100, 180, 100, 110), comp(105, 175, 200, 210), comp(300, 380)]
    groups = L.group_by_lane(bands)
    assert sorted(len(g) for g in groups) == [1, 2]


def test_grow_components_recupera_el_ancho_real_de_una_banda_marcada_solo_en_el_borde():
    gray = np.full((200, 400), 0.05, np.float32)
    gray[100:110, 100:200] = 0.8  # banda real de 100 px
    rim = comp(150, 175, 100, 110)  # la máscara solo marcó un trozo
    grown = L.grow_components([rim], gray)[0]
    assert (grown.x0, grown.x1) == pytest.approx((100, 200), abs=3)


def test_merge_split_bands_une_trozos_que_se_tocan_en_vertical():
    parts = [comp(100, 180, 100, 110), comp(110, 170, 108, 116), comp(100, 180, 200, 210)]
    merged = L.merge_split_bands(parts)
    assert [(m.y0, m.y1) for m in merged] == [(100, 116), (200, 210)]


def _lanes_with_top_row(n, top_y=50):
    return [[comp(i * 100, i * 100 + 80, top_y, top_y + 12), comp(i * 100, i * 100 + 80, 300, 310)]
            for i in range(n)]


def test_drop_well_row_quita_la_fila_alineada_mas_alta():
    out = L.drop_well_row(_lanes_with_top_row(8), gel_top=30, max_below_top=90)
    assert all(len(lane) == 1 and lane[0].y0 == 300 for lane in out)


def test_drop_well_row_no_toca_geles_con_pocas_bandas_ni_filas_no_alineadas():
    assert L.drop_well_row(_lanes_with_top_row(4), 30, 90) == _lanes_with_top_row(4)  # menos de 6 carriles
    lanes = _lanes_with_top_row(8)
    lanes[3] = [comp(300, 380, 10, 22)] + lanes[3]  # hay algo más alto: no es la fila de pocillos
    assert L.drop_well_row(lanes, 30, 90) == lanes


def _synthetic_gel(width=1500, height=600, n_lanes=10, pitch=120, first=180, bands=None):
    """Gel con fondo oscuro, carriles claros y bandas; devuelve (gris, máscara de probabilidad)."""
    gray = np.full((height, width), 0.02, np.float32)
    gray[:, first - pitch // 2 - 10: first + pitch * (n_lanes - 1) + pitch // 2 + 10] = 0.15
    prob = np.zeros_like(gray)
    for lane, ys in (bands or {}).items():
        cx = first + lane * pitch
        for y in ys:
            gray[y:y + 10, cx - 40: cx + 40] = 0.9
            prob[y:y + 10, cx - 40: cx + 40] = 0.95
    return gray, prob


def test_build_grid_cubre_todo_el_gel_incluidos_carriles_vacios_en_los_bordes():
    gray, prob = _synthetic_gel(bands={2: [300], 3: [320], 4: [310, 400], 6: [350]})
    comps = L.components_from_mask(prob)
    grid = L.build_grid(comps, gray, gray.shape[1])
    assert grid is not None
    assert len(grid.centers) == 10  # hay 10 carriles aunque solo 4 tienen bandas
    assert grid.pitch == pytest.approx(120, abs=4)
    expected = [180 + 120 * k for k in range(10)]
    assert max(abs(a - b) for a, b in zip(grid.centers, expected, strict=True)) < 8
    lanes = L.assign_to_grid(comps, grid)
    assert [len(x) for x in lanes] == [0, 0, 1, 1, 2, 0, 1, 0, 0, 0]
    assert grid.source == "bandas"


def test_build_grid_con_un_solo_carril_con_bandas_no_falla():
    gray, prob = _synthetic_gel(bands={4: [300, 400]})
    grid = L.build_grid(L.components_from_mask(prob), gray, gray.shape[1])
    assert grid is not None and any(abs(c - 660) < 20 for c in grid.centers)
    assert L.build_grid([], gray, gray.shape[1]) is None


def test_gel_extent_y_fila_superior():
    gray, _ = _synthetic_gel()
    x0, x1 = L.gel_extent(gray)
    assert 100 < x0 < 140 and 1320 < x1 < 1400
    img = np.full((300, 300), 0.02, np.float32)
    img[80:, :] = 0.2
    assert L.gel_top_row(img) == pytest.approx(80, abs=10)


def _wells_image(offset=0, width=1500, n=12, pitch=120, first=180):
    rng = np.random.default_rng(0)
    img = rng.normal(0.2, 0.004, (60, width)).astype(np.float32)
    for k in range(n):
        c = first + pitch * k + offset
        img[20:40, c - 18: c + 18] -= 0.08  # ranuras oscuras (≈30 % del paso)
    return img


def test_well_phase_encuentra_la_fase_de_ranuras_oscuras_y_claras():
    for sign in (1, -1):
        img = 0.2 + sign * (_wells_image() - 0.2)
        phase = L.well_phase(img, 120, 0, 60)
        assert phase is not None
        assert min(abs(phase - 180 % 120), 120 - abs(phase - 180 % 120)) < 6
    assert L.well_phase(_wells_image(), 120, 50, 55) is None  # franja demasiado delgada


def test_los_pocillos_afinan_la_fase_solo_si_coinciden_con_las_bandas():
    # carriles reales en 180 + 120·k; las bandas dan la fase con un error de 12 px
    gray, prob = _synthetic_gel(bands={2: [300], 3: [320], 4: [310], 6: [350]}, first=192)
    wells = np.full_like(gray, 0.15)
    for k in range(10):
        wells[100:130, 180 + 120 * k - 18: 180 + 120 * k + 18] -= 0.06
    gray[:260] = wells[:260]
    comps = L.components_from_mask(prob)
    con = L.build_grid(comps, gray, gray.shape[1], wells_gray=gray)
    assert con.source == "pocillos"
    err_wells = min(abs(c - 420) for c in con.centers)
    sin_pocillos = L.build_grid(comps, gray, gray.shape[1])
    assert err_wells < min(abs(c - 420) for c in sin_pocillos.centers)  # los pocillos acercan al centro real
    assert err_wells < 6
    # si los pocillos discrepan mucho (media vuelta de paso), se ignoran
    gray2, prob2 = _synthetic_gel(bands={2: [300], 3: [320], 4: [310], 6: [350]}, first=180)
    wells2 = np.full_like(gray2, 0.15)
    for k in range(10):
        wells2[100:130, 240 + 120 * k - 18: 240 + 120 * k + 18] -= 0.06  # desfasados 60 px
    gray2[:260] = wells2[:260]
    sin = L.build_grid(L.components_from_mask(prob2), gray2, gray2.shape[1], wells_gray=gray2)
    assert sin.source == "bandas"


def _gel_with_aligned_bands(n=10, y=300, pitch=120, first=180):
    gray, prob = _synthetic_gel(bands={k: [y] for k in range(n)}, n_lanes=n, pitch=pitch, first=first,
                                width=first + pitch * n + 120)
    return gray, prob


def test_drop_well_row_exige_estar_cerca_del_borde_del_gel():
    lanes = _lanes_with_top_row(8, top_y=300)
    # las bandas alineadas a 300 px del borde del gel son bandas reales (mismo amplicón en todos)
    assert L.drop_well_row(lanes, gel_top=50, max_below_top=90) == lanes
    # pegadas al borde son pocillos
    near = L.drop_well_row(_lanes_with_top_row(8, top_y=60), gel_top=50, max_below_top=90)
    assert all(len(x) == 1 for x in near)


def test_amplicones_alineados_en_todos_los_carriles_no_se_pierden():
    from gelscope_api.engine.unet import raw_lanes_from_mask
    gray, prob = _gel_with_aligned_bands()
    lanes = raw_lanes_from_mask(prob, None, 0, 0, gray=gray)
    assert [len(x.bands) for x in lanes].count(1) == 10


def test_estimate_pitch_con_bandas_angostas_y_todos_los_carriles_ocupados():
    centers = [180 + 120 * k for k in range(10)]
    for bw in (40, 50, 60):
        assert L.estimate_pitch(centers, 1500, band_width=bw) == pytest.approx(120, abs=3)


def test_estimate_pitch_considera_el_tope_inclusive_con_dos_carriles():
    assert L.estimate_pitch([100, 300], 400, band_width=140) == pytest.approx(200, abs=2)


def test_with_lane_count_recorta_a_la_ventana_con_mas_bandas_y_extiende_en_el_lado_libre():
    gray, prob = _synthetic_gel(bands={2: [300], 3: [320], 4: [310, 400], 6: [350]})
    comps = L.components_from_mask(prob)
    grid = L.build_grid(comps, gray, gray.shape[1])
    assert len(grid.centers) == 10
    four = L.with_lane_count(grid, comps, 4, gray.shape[1])
    assert len(four.centers) == 4 and len(four.edges) == 5
    assert four.centers[0] <= grid.centers[4] <= four.centers[-1]  # incluye el carril con más bandas
    twelve = L.with_lane_count(grid, comps, 12, gray.shape[1])
    assert len(twelve.centers) == 12
    assert all(b - a == pytest.approx(grid.pitch) for a, b in zip(twelve.centers, twelve.centers[1:], strict=False))
    assert L.with_lane_count(grid, comps, 10, gray.shape[1]) is grid


def test_unet_respeta_lane_count_de_la_spec():
    from gelscope_api.engine.unet import raw_lanes_from_mask
    gray, prob = _synthetic_gel(bands={2: [300], 3: [320], 4: [310, 400], 6: [350]})
    spec = Spec(bandThreshold=0.5, questionableThreshold=0.7, laneCount=5)
    lanes = raw_lanes_from_mask(prob, spec, 0, 0, gray=gray)
    assert len(lanes) == 5 and sum(len(x.bands) for x in lanes) >= 4
    assert lanes[0].x0 < lanes[0].x1 <= lanes[1].x0 + 1
