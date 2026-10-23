# Despliegue de la API de Gelscope en la VPS

Guía para instalar la API (FastAPI + uvicorn, un solo proceso) detrás de Caddy en una VPS Linux **sin GPU**.

> **Estado:** los archivos de esta carpeta (Caddyfile, unidad systemd) **no se han probado en una VPS real**;
> se verificó la API y el CLI en local. Siga la sección «Verificación» después de instalar.

## 1. Requisitos de la VPS

| Recurso | Mínimo |
|---|---|
| Sistema | Linux x86-64 con systemd (Ubuntu 22.04/24.04 o Debian 12) |
| CPU | 4 vCPU |
| RAM | 4 GB. Con los topes por defecto (`MAX_IMAGE_PIXELS` 100 M y `MAX_DECODED_BYTES` 400 MB) el motor clásico usó como máximo ≈1,2 GB en las pruebas con imágenes sintéticas de gris/RGB (U-Net no medida) |
| Disco | 20 GB (los temporales se purgan; el espacio lo ocupan el sistema, PyTorch y los pesos) |
| GPU | No se usa |
| Red | Puertos 80 y 443 abiertos; dominio con DNS apuntando a la VPS |
| Software | Python 3.11+, `python3-venv`, Caddy 2 |

## 2. Estructura de `/opt/gelscope`

```
/opt/gelscope/
├── app/            # copia de services/api del repositorio (código)
├── venv/           # entorno virtual de Python
├── models/         # pesos opcionales de la U-Net (MODEL_PATH)
├── jobs.db         # cola persistente: solo metadatos
├── tmp/<jobId>/    # imagen y resultado temporales (se purgan)
├── logs/           # gelscope-api.log (con rotación; nunca incluye imágenes)
└── gelscope.env    # variables de entorno (ver gelscope.env.example)
```

`jobs.db`, `tmp/` y `logs/` los crea la propia API al iniciar.

## 3. Instalación

```bash
# Usuario de servicio y carpetas
sudo useradd --system --home /opt/gelscope --shell /usr/sbin/nologin gelscope
sudo mkdir -p /opt/gelscope/app /opt/gelscope/models
sudo chown -R gelscope:gelscope /opt/gelscope

# Código (desde su copia del repositorio)
sudo rsync -a services/api/ /opt/gelscope/app/ --exclude .venv --exclude tests --exclude __pycache__

# Entorno virtual y dependencias
sudo -u gelscope python3 -m venv /opt/gelscope/venv
sudo -u gelscope /opt/gelscope/venv/bin/pip install --upgrade pip
sudo -u gelscope /opt/gelscope/venv/bin/pip install -r /opt/gelscope/app/requirements.txt
```

### 3.1 PyTorch solo CPU (solo si usará la U-Net)

El motor clásico (por defecto) **no necesita PyTorch**. Para la U-Net, instale la versión de CPU: la
versión por defecto de `pip` descarga cientos de MB de librerías CUDA que aquí no sirven.

```bash
sudo -u gelscope /opt/gelscope/venv/bin/pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu
sudo -u gelscope /opt/gelscope/venv/bin/pip install -r /opt/gelscope/app/requirements-model.txt
```

Los pesos se colocan en `/opt/gelscope/models/` y se activan con `MODEL_PATH` (ver `services/api/README.md`).
El ajuste fino **no** se hace en la VPS ni con imágenes de los analistas (RNF-SEG-03).

### 3.2 Configuración

```bash
sudo install -o gelscope -g gelscope -m 640 deploy/gelscope.env.example /opt/gelscope/gelscope.env
sudo nano /opt/gelscope/gelscope.env    # ajuste MAX_IMAGE_BYTES, JOB_TTL_SECONDS, MODEL_PATH…
```

| Variable | Valor recomendado | Descripción |
|---|---|---|
| `MAX_IMAGE_BYTES` | `52428800` | Tamaño máximo de imagen (50 MiB) |
| `JOB_TTL_SECONDS` | `3600` | Retención máxima de temporales (RNF-SEG-02) |
| `MAX_IMAGE_PIXELS` / `MAX_DECODED_BYTES` | `100000000` / `400000000` | Topes de píxeles y de tamaño decodificado; responden 413. Protegen la RAM frente a TIFF comprimidos enormes |
| `PURGE_INTERVAL_SECONDS` | `300` | Purga periódica cada 5 minutos |
| `GELSCOPE_ENGINE` | `auto` | U-Net si `MODEL_PATH` existe; si no, motor clásico |
| `MODEL_SHA256` | — | SHA-256 esperado de los pesos; se verifica antes de cargarlos (recomendado). Deje el `.pth` de solo lectura y propiedad de root |
| `MODEL_ALLOW_UNSAFE_PICKLE` | — | `1` permite un `.pth` que requiera pickle completo (ejecuta código del archivo). No lo defina salvo que confíe en el archivo |

### 3.3 Servicio systemd

```bash
sudo cp deploy/gelscope-api.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gelscope-api
sudo systemctl status gelscope-api
```

La unidad usa **un solo worker** (`--workers 1`): la cola procesa un trabajo a la vez. No aumente los workers.

### 3.4 HTTPS con Caddy

```bash
# Edite el dominio en deploy/Caddyfile y copie
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo mkdir -p /var/log/caddy && sudo chown caddy:caddy /var/log/caddy
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

El `Caddyfile` acepta cuerpos de hasta 51 MiB (50 MiB de imagen + metadatos), exige TLS 1.2 o superior
(RNF-SEG-01) y solo enruta `/v1/*`.

### 3.5 Alternativa: Docker (solo la API)

`services/api/Dockerfile` y `deploy/docker-compose.yml` ejecutan la API en un contenedor (Python 3.12, usuario sin privilegios, sistema de archivos de solo lectura salvo `/data`, 3 GB de memoria como `MemoryMax`). La app de escritorio **no** va en Docker: es de Windows.

```bash
cd deploy
docker compose up -d --build                    # motor clásico; API en http://127.0.0.1:8000 (solo este equipo)
```

Con la U-Net (PyTorch CPU en la imagen, ≈ 1,9 GB; los pesos se montan, no se incluyen):

```bash
export WITH_MODEL=1 MODEL_DIR=/ruta/a/los/pesos MODEL_FILE=universal_dec2023_checkpoint.pth   # opcional: MODEL_SHA256
docker compose up -d --build
curl http://127.0.0.1:8000/v1/health            # "model":{"name":"gelscope-unet",...} y "status":"ok"
```

Con HTTPS y un dominio (Caddy en otro contenedor): defina `GELSCOPE_DOMAIN` en `deploy/.env` y use `docker compose --profile proxy up -d`. Sin dominio (`localhost`) Caddy usa su propia CA y solo sirve para probar. Los datos (cola, temporales, registros) quedan en el volumen `gelscope-data`; la CLI se usa con `docker compose exec api python -m gelscope_admin status`. La API usa el puerto 8000 solo en la interfaz local; para otros equipos use el perfil `proxy`.

Probado en Docker Desktop (Windows, motor Linux): health, un análisis completo con el motor clásico, una foto real con la U-Net (13 carriles, igual que sin Docker, ≈ 2,6 s y ≈ 520 MB) y Caddy con certificado local. **No probado:** una VPS real ni el límite de memoria con una imagen de 100 MP.

## 4. Verificación

```bash
curl -s https://gelscope.example.org/v1/health | python3 -m json.tool
```

Debe responder `status: ok`, el nombre del modelo en `model.name` (`gelscope-classic` si no hay pesos) y los
límites configurados. Compruebe también que TLS 1.1 queda rechazado:

```bash
openssl s_client -connect gelscope.example.org:443 -tls1_1 </dev/null 2>&1 | grep -i "alert\|error"
```

Después configure la URL (`https://gelscope.example.org`) en la pestaña **Configuración** de la app de escritorio y
use «Guardar y probar conexión».

## 5. Operación (CLI de administración)

El CLI se ejecuta por SSH, lee `jobs.db` y `logs/` y no abre puertos de red:

```bash
cd /opt/gelscope/app
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin status
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin jobs list --state running
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin jobs show <jobId>
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin logs tail -n 100
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin purge --expired
sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin purge <jobId>
```

Alias práctico: `alias gelscope-admin='sudo -u gelscope GELSCOPE_HOME=/opt/gelscope /opt/gelscope/venv/bin/python -m gelscope_admin'`.

**Verificación de RF-27** (sin temporales tras el plazo): `gelscope-admin status` debe mostrar `Carpetas en tmp/ : 0`
una hora después del último trabajo (la purga periódica corre cada 5 minutos).

## 6. Actualización

```bash
sudo rsync -a services/api/ /opt/gelscope/app/ --exclude .venv --exclude tests --exclude __pycache__
sudo -u gelscope /opt/gelscope/venv/bin/pip install -r /opt/gelscope/app/requirements.txt
sudo systemctl restart gelscope-api
```

Al reiniciar, los trabajos en cola se retoman y los que estaban en ejecución pasan a `failed` (la app permite reintentar).

## 7. Seguridad y privacidad

- **El MVP no tiene autenticación.** Cualquiera que conozca la URL puede enviar trabajos. Restrinja el acceso por red
  (por ejemplo, con el cortafuegos de la VPS permitiendo solo la IP de la universidad) hasta que se defina un mecanismo.
- La imagen vive solo en `tmp/<jobId>/` y se elimina al terminar, cancelar o vencer (máximo 1 hora).
- Los registros no contienen imágenes ni su contenido. Las imágenes no se usan para entrenar modelos.
- `uvicorn` escucha solo en `127.0.0.1`; únicamente Caddy es accesible desde fuera.

## 8. Solución de problemas

| Síntoma | Causa probable |
|---|---|
| `/v1/health` responde 503 | El motor no está listo: revise `journalctl -u gelscope-api`. |
| `/v1/health` responde `"status": "degraded"` con `warning` | `MODEL_PATH` está definido pero el modelo no cargó (no existe, falta PyTorch, SHA-256 distinto, pesos corruptos o que exigen pickle). La API usa el motor clásico, que no sirve con fotos reales: corrija y reinicie. |
| Subidas de 40–50 MB fallan con 413 | `request_body.max_size` de Caddy o `MAX_IMAGE_BYTES` menores a lo necesario. |
| Subidas lentas se cortan | Aumente `write_timeout` en el `Caddyfile`. |
| Trabajos `failed` tras reiniciar | Esperado para los que estaban en ejecución; reintentar desde la app. |
