# Gelscope · API de análisis (FastAPI). Contexto de construcción: services/api
#   docker build -t gelscope-api services/api                       # motor clásico
#   docker build --build-arg WITH_MODEL=1 -t gelscope-api services/api   # con PyTorch CPU para la U-Net
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    GELSCOPE_HOME=/data

# Usuario sin privilegios; /data guarda la cola (jobs.db), los temporales y los registros.
RUN useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin gelscope \
    && mkdir -p /data /models \
    && chown gelscope:gelscope /data

WORKDIR /app
COPY requirements.txt requirements-model.txt ./
RUN pip install -r requirements.txt

# Opcional: U-Net (PyTorch solo CPU, versión probada). Los pesos NO van en la imagen: se montan en /models.
ARG WITH_MODEL=0
RUN if [ "$WITH_MODEL" = "1" ]; then \
        pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu \
        && pip install -r requirements-model.txt; \
    fi

COPY pyproject.toml ./
COPY gelscope_api ./gelscope_api
COPY gelscope_admin ./gelscope_admin

USER gelscope
EXPOSE 8000

# /v1/health responde 200 con status ok o degraded (ver `warning`); 503 si el motor no está listo.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/v1/health', timeout=4).status == 200 else 1)"

# Un solo proceso: la cola es SQLite y corre un trabajo a la vez (D-12).
CMD ["uvicorn", "gelscope_api.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
