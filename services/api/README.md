# Gelscope API

Servicio FastAPI que implementa `docs/openapi.yaml` (5 endpoints bajo `/v1`, sin autenticación).

## Ejecución

```bash
python -m venv .venv && .venv/Scripts/pip install -r requirements.txt   # Linux: .venv/bin/pip
GELSCOPE_HOME=./var uvicorn gelscope_api.main:create_app --factory --port 8000
```

`GELSCOPE_HOME` contiene `jobs.db`, `tmp/<jobId>/` y `logs/`. Un solo proceso (un solo worker).

## Variables de entorno

| Variable | Predeterminado | Descripción |
|---|---|---|
| `GELSCOPE_HOME` | `var` | Carpeta de datos |
| `MAX_IMAGE_BYTES` | `52428800` | Tamaño máximo de imagen (50 MiB) |
| `JOB_TTL_SECONDS` | `3600` | Retención de temporales (tope 3600) |
| `PURGE_INTERVAL_SECONDS` | `300` | Periodo de la purga |
| `MAX_IMAGE_PIXELS` | `100000000` | Tope de píxeles por imagen (413) |
| `MAX_DECODED_BYTES` | `400000000` | Tope del tamaño decodificado: píxeles × canales × bytes por muestra (413) |
| `MAX_PENDING_JOBS` | `50` | Trabajos en cola antes de responder 503 |
| `GELSCOPE_ENGINE` | `auto` | `auto` (clásico o U-Net) o `fake` |
| `MODEL_PATH` | — | Pesos de la U-Net; si no existe o no carga se usa `ClassicEngine` y `/v1/health` queda `degraded` |
| `MODEL_SHA256` | — | SHA-256 esperado de los pesos (se verifica antes de cargar) |
| `MODEL_ALLOW_UNSAFE_PICKLE` | — | `1` permite pickle completo (ejecuta código del archivo); por defecto se carga con `weights_only=True` (D-68) |

`/v1/health` informa el motor activo en `model.name` (`gelscope-classic` o `gelscope-unet`) y, si `MODEL_PATH` está definido pero el modelo no cargó, responde `status: "degraded"` con un `warning` (D-67).

## Motores

- **ClassicEngine** (por defecto, sin pesos): perfiles de intensidad y `scipy.signal.find_peaks`.
  Cubre carriles, bandas, presencia/ausencia, peso molecular (interpolación log-lineal con el
  marcador), cuestionables y advertencias de calidad. Con rotación distinta de 0 el recorte
  se endereza para detectar y las coordenadas vuelven a la imagen original (D-74).
- **UNetEngine** (opcional): U-Net con encoder ResNet-18, 1 canal de entrada y 2 clases,
  inferencia por mosaicos de 1024 px con 64 px de solape.

## Cómo colocar los pesos de GelGenie

1. Instale PyTorch solo CPU y el extra del modelo:
   `pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu` y
   `pip install -r requirements-model.txt`. Para desarrollar y probar: `pip install -r requirements-dev.txt`.
2. Descargue los pesos publicados por el usuario `mattaq` en Hugging Face y revise su licencia
   (Apache-2.0 en los modelos probados). Este repositorio **no** los incluye ni los descarga.
   Probado: [`mattaq/GelGenie-Universal-Dec-2023`](https://huggingface.co/mattaq/GelGenie-Universal-Dec-2023),
   archivo `checkpoints/checkpoint_epoch_579.pth` (172 MB). Existen también variantes
   (`GelGenie-Universal-FineTune-May-2024`, `GelGenie-Universal-Extended-Dec-2023`, …) que no se han probado.
3. No hace falta convertir nada: el checkpoint guarda la red en la clave `network` y `UNetEngine` la lee
   (también acepta `model_state_dict`, `state_dict` o un `state_dict` directo). La arquitectura es
   `smp.Unet("resnet18", encoder_weights=None, in_channels=1, classes=2)`; las bandas deben ser **más claras**
   que el fondo (el motor invierte solo las imágenes de fondo claro). Guárdelo, por ejemplo, en
   `/opt/gelscope/models/gelgenie-universal-dec2023.pth`.
4. Defina `MODEL_PATH=/opt/gelscope/models/gelgenie-universal-dec2023.pth` y reinicie el servicio.
   Si el archivo no existe o no carga, la API arranca con `ClassicEngine` (revise `logs/` y `/v1/health`).

> En 3 fotos reales de geles, `ClassicEngine` falla y `UNetEngine` con estos pesos acierta el número de carriles
> y la escalera, aunque omite alguna banda saturada. Detalle en `docs/VERIFICACION_MVP.md` §8.2.

### Ajuste fino (fuera de la VPS)

El entrenamiento y el ajuste fino **no** se hacen en la VPS ni con imágenes enviadas por los
analistas (RNF-SEG-03). Use un equipo aparte con las imágenes que el laboratorio autorice por
escrito, ajuste los pesos con `segmentation-models-pytorch` y copie solo el archivo resultante
a la VPS. Valide contra RNF-CAL-01 a RNF-CAL-03 antes de desplegarlo.

## Pruebas

```bash
python -m pytest
python -m ruff check .
```
