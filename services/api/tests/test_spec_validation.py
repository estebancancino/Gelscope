"""Validación semántica de la spec (422 invalid_spec), topes y errores sin rutas (RF-06, RNF-SEG)."""
import pytest
from conftest import SPEC, form, png_bytes

DATA = png_bytes(1)  # 100×80 px


def post(client, spec, data=DATA):
    _, kw = form(data, spec=spec)
    return client.post("/v1/jobs", **kw)


@pytest.mark.parametrize("extra", [
    {"crop": {"x": 90, "y": 0, "width": 20, "height": 10}},       # se sale por la derecha
    {"crop": {"x": 0, "y": 75, "width": 10, "height": 10}},       # se sale por abajo
    {"noiseZone": {"x": 0, "y": 0, "width": 101, "height": 5}},
    {"laneSeparatorsX": [50, 50]},                                 # repetidos
    {"laneSeparatorsX": [0, 40]},                                  # en el borde
    {"laneSeparatorsX": [40, 100]},
    {"lanes": [{"index": 1, "type": "marker"}, {"index": 1, "type": "sample"}]},
    {"laneCount": 201},
    {"laneCount": 100000},
    {"laneSeparatorsX": list(range(1, 202))},
])
def test_spec_incoherente_con_la_imagen_da_422(client, extra):
    r = post(client, {**SPEC, **extra})
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "invalid_spec"
    assert "C:\\" not in r.text and "tmp" not in r.text.lower()


def test_spec_coherente_se_acepta(client):
    spec = {**SPEC, "crop": {"x": 10, "y": 10, "width": 80, "height": 60},
            "laneSeparatorsX": [30, 60], "laneCount": 3,
            "lanes": [{"index": 1, "type": "marker"}, {"index": 2, "type": "sample"}]}
    assert post(client, spec).status_code == 202


def test_imagen_ilegible_no_filtra_la_ruta_del_servidor(client):
    bad = b"\xff\xd8\xff\xe0" + b"basura" * 40  # firma JPEG con cuerpo inválido
    _, kw = form(bad, fmt="jpeg")
    r = client.post("/v1/jobs", **kw)
    assert r.status_code in (415, 422)
    assert "image.bin" not in r.text and "tmp" not in r.text.lower() and "\\" not in r.text
