"""Carga segura de pesos (RNF-SEG), estado degraded de /health (RNF-DIS-02) y rejilla de pocos carriles (RF-08)."""
import numpy as np
import pytest
from fastapi.testclient import TestClient

from gelscope_api.config import Settings
from gelscope_api.engine import lanes as L
from gelscope_api.engine.base import EngineError
from gelscope_api.engine.classic import ClassicEngine
from gelscope_api.engine.unet import (
    extract_state_dict,
    file_sha256,
    load_checkpoint,
    load_torch_predictor,
    raw_lanes_from_mask,
)
from gelscope_api.main import create_app, select_engine
from gelscope_api.schemas import Spec

torch = pytest.importorskip("torch")
pytest.importorskip("segmentation_models_pytorch")


class Malicious:
    """Pickle que ejecutaría código al cargarse con weights_only=False."""
    def __reduce__(self):
        return (print, ("ejecutado",))


def test_load_checkpoint_rechaza_pickle_con_codigo_por_defecto(tmp_path, capsys):
    p = tmp_path / "malo.pth"
    torch.save({"network": {}, "x": Malicious()}, p)
    with pytest.raises(EngineError, match="pickle completo"):
        load_checkpoint(p)
    assert "ejecutado" not in capsys.readouterr().out
    load_checkpoint(p, allow_unsafe=True)  # solo con la variable explícita
    assert "ejecutado" in capsys.readouterr().out


def test_load_checkpoint_verifica_sha256(tmp_path):
    p = tmp_path / "pesos.pth"
    torch.save({"network": {"w": torch.zeros(2)}, "epoch": 3}, p)
    assert load_checkpoint(p, file_sha256(p))["epoch"] == 3
    with pytest.raises(EngineError, match="SHA-256"):
        load_checkpoint(p, "0" * 64)


def test_load_torch_predictor_ida_y_vuelta_con_formato_gelgenie(tmp_path):
    import segmentation_models_pytorch as smp
    model = smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=2)
    opt = torch.optim.Adam(model.parameters())
    p = tmp_path / "gg.pth"
    torch.save({"network": model.state_dict(), "optimizer": opt.state_dict(),
                "scheduler": torch.optim.lr_scheduler.CosineAnnealingLR(opt, 10).state_dict(),
                "epoch": 7}, p)
    predict = load_torch_predictor(p, sha256=file_sha256(p))
    out = predict(np.random.default_rng(0).random((70, 90), dtype=np.float32))
    assert out.shape == (70, 90) and 0.0 <= out.min() and out.max() <= 1.0
    assert set(extract_state_dict({"network": {"a": 1}})) == {"a"}


def test_modelo_que_no_carga_deja_la_api_degraded(tmp_path):
    bad = tmp_path / "malo.pth"
    bad.write_bytes(b"no son pesos")
    s = Settings(home=tmp_path / "h", model_path=str(bad), purge_interval_seconds=3600)
    eng, issue = select_engine(s)
    assert isinstance(eng, ClassicEngine) and "No se pudo cargar el modelo" in issue
    with TestClient(create_app(s)) as c:
        body = c.get("/v1/health").json()
    assert body["status"] == "degraded" and "motor clásico" in body["warning"]


def test_health_ok_sin_model_path_no_advierte(client):
    body = client.get("/v1/health").json()
    assert body["status"] == "ok" and "warning" not in body


def _grid_mask(n, pitch, width, first):
    gray = np.full((400, width), 0.02, np.float32)
    gray[:, first - pitch // 2: first + pitch * (n - 1) + pitch // 2] = 0.15
    prob = np.zeros_like(gray)
    for k in range(n):
        cx = first + k * pitch
        gray[200:210, cx - 40: cx + 40] = 0.9
        prob[200:210, cx - 40: cx + 40] = 0.95
    return gray, prob


@pytest.mark.parametrize("n,pitch,width", [(3, 250, 800), (4, 200, 800), (2, 300, 800)])
def test_pocos_carriles_que_ocupan_la_imagen_conservan_el_paso(n, pitch, width):
    first = pitch // 2
    gray, prob = _grid_mask(n, pitch, width, first)
    lanes = raw_lanes_from_mask(prob, None, 0, 0, gray=gray)
    assert [len(ln.bands) for ln in lanes] == [1] * n
    assert len(lanes) == n


def test_estimate_pitch_acepta_pasos_de_mas_del_20_por_ciento_del_ancho():
    assert L.estimate_pitch([100, 300, 500, 700], 800, band_width=80) == pytest.approx(200, abs=3)


def test_separadores_duplicados_no_crean_carriles_de_ancho_cero():
    prob = np.zeros((200, 1000), np.float32)
    prob[50:60, 100:200] = 0.9
    spec = Spec(bandThreshold=0.5, questionableThreshold=0.7, laneSeparatorsX=[900, 300, 300])
    lanes = raw_lanes_from_mask(prob, spec, 0, 0)
    assert all(ln.x1 > ln.x0 for ln in lanes) and len(lanes) == 3
