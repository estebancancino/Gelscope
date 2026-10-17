# Prompt para Claude Code — MVP de Gelscope

> Cómo usarlo: copia la carpeta `docs/` de este kit en la raíz de un repositorio vacío, abre Claude Code en esa carpeta y pega todo lo que está debajo de la línea.

---

Vas a construir el MVP de **Gelscope**, un sistema que analiza imágenes de geles de electroforesis para el Laboratorio de Geomicrobiología de la Universidad de La Frontera. El sistema detecta carriles y bandas, determina presencia o ausencia de bandas y estima peso molecular. El analista revisa y corrige los resultados antes de exportarlos.

## 1. Fuentes de verdad (léelas antes de escribir código)

Todo está en `docs/`. Si algo de este prompt contradice esos archivos, este prompt manda, porque recoge decisiones posteriores del equipo.

| Archivo | Qué contiene |
|---|---|
| `docs/SRS_Gelscope_0.1.0.pdf` | Requisitos RF-01 a RF-27 y RNF. Lee las secciones 3.1 a 3.4, 4.1 y 4.5 completas. |
| `docs/contrato_de_funciones_v0.1.md` | Módulos M1 a M6, firmas de funciones, tipos compartidos y estados. |
| `docs/openapi.yaml` | Contrato exacto de los 5 endpoints de la API. Es vinculante: respeta rutas, esquemas y códigos de error. |
| `docs/gelscope_schema.sql` | Esquema SQLite de la app de escritorio. Úsalo tal cual como primera migración. |
| `docs/diagramas/` | C4 (contexto, contenedores, componentes, despliegue), casos de uso, BPMN, dominio y base de datos. |

Correcciones al contrato de funciones que debes aplicar:
- **Sin autenticación.** Ignora toda mención a `X-API-Key` y al error `Unauthorized`.
- `saveResult` lo llama M5 (el orquestador), no M1.
- Las rutas llevan el prefijo `/v1` (como en `openapi.yaml`).

## 2. Stack y decisiones cerradas

| Parte | Decisión |
|---|---|
| App de escritorio | Electron + TypeScript. Interfaz en React + Vite (el equipo aún no lo confirma; úsalo salvo que te indiquen otra cosa). Windows 10/11 de 64 bits es el objetivo; debe correr también en desarrollo en macOS/Linux. |
| Persistencia local | SQLite con `better-sqlite3` en el proceso principal. Transacciones en todo guardado (RNF-FIA-01). `PRAGMA foreign_keys = ON` en cada conexión. |
| Imágenes en la app | `sharp` para leer metadatos (TIFF, PNG, JPEG), generar miniaturas, la copia reducida y el PNG anotado (composición con SVG). `crypto` para SHA-256. |
| Exportación | PDF con `pdfkit`, CSV UTF-8 con BOM opcional, PNG anotado con `sharp`. Solo datos locales (RNF-DIS-01). |
| API | Python 3.11+, FastAPI, uvicorn, Pydantic v2, `sqlite3` estándar. Un solo proceso. |
| Cola | Persistente en SQLite (`jobs.db`). Un trabajo a la vez, en orden de llegada. El ejecutor es una tarea asyncio iniciada en el `lifespan` de FastAPI; la inferencia corre en un hilo (`run_in_threadpool` o `asyncio.to_thread`) para no bloquear la API. Al iniciar, retoma los trabajos `queued` y marca como `failed` los que quedaron `running`. |
| Modelo | PyTorch solo CPU + `segmentation-models-pytorch` (U-Net con encoder ResNet-18, 1 canal de entrada, 2 clases), la arquitectura liviana de GelGenie. No hay GPU. |
| HTTPS | Caddy como proxy inverso delante de uvicorn. Es infraestructura: solo entrega un `Caddyfile` de ejemplo. |
| Administración | CLI en Python (Typer o argparse) que se ejecuta por SSH en la VPS. |
| Logs | Archivos en la carpeta `logs/` de cada aplicación, con rotación. Nunca incluir la imagen ni su contenido (RNF-MAN-02). |

Límites y parámetros (todos configurables por variables de entorno o archivo de configuración):
- Tamaño máximo de imagen: **50 MiB** (`MAX_IMAGE_BYTES=52428800`). Caddy debe aceptar un poco más para los metadatos.
- Retención de temporales en la VPS: máximo 1 hora (`JOB_TTL_SECONDS=3600`); purga periódica cada 5 minutos.
- Inferencia por **mosaicos de 1024 px con 64 px de solape** para que la RAM no dependa del tamaño de la imagen (una imagen de 25 MP cabe en unos 1,5 GB).
- Para `task = lanes`, la app envía una **copia reducida** de la imagen (lado mayor 2048 px). Para `task = full`, la imagen completa.

## 3. Estructura del repositorio

```
gelscope/
├── CLAUDE.md                  # créalo: convenciones del proyecto (ver sección 8)
├── docs/                      # especificaciones (no modificar salvo pedido)
├── apps/desktop/              # Electron
│   ├── src/main/              # proceso principal: M1, M3, M4, IPC, logger
│   ├── src/preload/           # contextBridge con la API tipada para la UI
│   ├── src/renderer/          # React: M5 (vistas + orquestador)
│   ├── src/shared/            # tipos compartidos del contrato
│   └── tests/
├── services/api/              # FastAPI
│   ├── gelscope_api/
│   │   ├── main.py            # app, lifespan, routers
│   │   ├── routers/           # health.py, jobs.py
│   │   ├── schemas.py         # modelos Pydantic = openapi.yaml
│   │   ├── jobs_repo.py       # cola persistente en SQLite
│   │   ├── runner.py          # ejecutor de trabajos (uno a la vez)
│   │   ├── temp_store.py      # temporales y purga
│   │   ├── engine/            # motor de inferencia (M2 modelo)
│   │   ├── errors.py          # problem+json
│   │   └── logging_conf.py
│   ├── gelscope_admin/        # CLI de administración
│   └── tests/
└── deploy/                    # Caddyfile, unidad systemd, guía de despliegue
```

## 4. Requisitos por parte

### 4.1 API (`services/api`)

- Implementa exactamente los 5 endpoints de `openapi.yaml`: `GET /v1/health`, `POST /v1/jobs`, `GET /v1/jobs/{jobId}`, `GET /v1/jobs/{jobId}/result`, `DELETE /v1/jobs/{jobId}`.
- **Idempotencia:** `POST /v1/jobs` con un `jobId` existente y el mismo `imageSha256` devuelve 200 con el trabajo existente; con otro hash, 409 `job_conflict`.
- Errores en `application/problem+json` con los `code` del OpenAPI (413, 415, 422, 404, 409, 410, 503).
- `GET /v1/jobs/{jobId}` incluye la cabecera `Retry-After` y la etapa (`preparing`, `lanes`, `bands`, `molecular_weight`) con progreso de 0 a 1.
- `DELETE` cancela si está en cola o en ejecución (la ejecución debe revisar una bandera de cancelación entre etapas y entre mosaicos) y borra imagen y artefactos. Repetirlo devuelve 200.
- Los resultados expiran según `JOB_TTL_SECONDS`; pedir un resultado expirado devuelve 410.
- `jobs.db` guarda solo metadatos. La imagen vive en `tmp/<jobId>/` y se borra al terminar el ciclo (RF-27, RNF-SEG-02).
- Las imágenes nunca se usan para entrenamiento (RNF-SEG-03): no las copies fuera de `tmp/`.

### 4.2 Motor de inferencia (`services/api/gelscope_api/engine`)

Define una interfaz `Engine` con un método `analyze(image, spec, task, on_progress, is_cancelled) -> AnalysisResult` y **dos implementaciones**:

1. **`ClassicEngine` (por defecto, sin pesos):** permite que el MVP funcione de punta a punta sin un modelo entrenado.
   - Preprocesamiento: escala de grises, normalización de 16 bits a [0, 1], recorte y rotación según la spec. Si el fondo es claro y las bandas oscuras, invertir.
   - Carriles: perfil de intensidad por columnas suavizado; los valles separan carriles. Si la spec trae `laneSeparatorsX` o `laneCount`, se respetan.
   - Bandas: por carril, perfil por filas, detección de picos (`scipy.signal.find_peaks`) con prominencia relativa al umbral `bandThreshold`. Ignorar `noiseZone` y carriles `excluded`.
   - Presencia o ausencia por carril (RF-13): `present`, `absent`, `empty`, `excluded`.
2. **`UNetEngine`:** carga un archivo de pesos (`MODEL_PATH`) para la U-Net ResNet-18; si el archivo no existe, la API arranca con `ClassicEngine` y `/v1/health` lo informa en `model.name`. Inferencia por mosaicos con solape; los carriles y bandas se obtienen de la máscara (componentes conexos agrupados por columna).

Comunes a ambas:
- **Peso molecular (RF-14):** solo si hay un carril de tipo `marker` y la spec trae `marker.weights`. Ajusta log10(peso) frente a la posición vertical de las bandas del marcador e interpola. Sin marcador válido: `molecularWeight = null` en todas las bandas y la advertencia `no_valid_marker`.
- **Cuestionables (RF-15):** confianza por debajo de `questionableThreshold`, o inconsistencias (banda fuera del rango del marcador, carril con señal ambigua). Cada marca lleva sus `reasons`.
- **Calidad de imagen (SRS 3.4):** advertencias `saturated_image`, `blurry_image`, `incomplete_gel`.
- La versión del modelo se informa en cada resultado.

No entrenes ni descargues modelos en este trabajo. Deja documentado en `services/api/README.md` cómo colocar los pesos de GelGenie (Hugging Face, usuario `mattaq`) y cómo hacer el ajuste fino fuera de la VPS.

### 4.3 App de escritorio (`apps/desktop`)

- **Separación estricta:** la interfaz (renderer) nunca accede a SQLite, al sistema de archivos ni a la red. Solo usa la API tipada expuesta por `preload` con `contextBridge` (`contextIsolation: true`, `nodeIntegration: false`).
- **M1 Cliente API** (`src/main/api-client`): las 5 funciones del contrato, reintentos con backoff ante errores de red sin duplicar (mismo `jobId`), traducción de problem+json a errores con nombre, respeto de `Retry-After`.
- **M3 Importación y persistencia:** todas las funciones del contrato. La base y los archivos viven en la carpeta de datos de la app (`app.getPath('userData')`): `gelscope.db`, `imagenes/`, `exportaciones/`, `respaldos/`, `logs/`. La primera migración es `docs/gelscope_schema.sql`.
- **M4 Exportación:** PDF (identificación de la muestra, imagen anotada, resumen, resultados, confianza, revisiones, notas y versión del modelo, diferenciando resultados automáticos de correcciones humanas), CSV (una fila por banda) y PNG anotado con leyenda. Bloquea exportar si `resultado_obsoleto = 1` (RF-17).
- **M5 Interfaz y flujo:** vistas Importar, Especificar, Procesando, Resultados, Exportar, Historial y Configuración (SRS 3.1.1), con navegación visible entre Análisis, Historial y Configuración, e indicador de cuatro pasos en el flujo principal. Los estados (dudosa, confirmada, descartada) no se comunican solo con color: usa etiquetas, íconos o estilos de línea (RNF-USA-02). Textos de la interfaz en español.
- **Especificar (RF-09 a RF-11):** sobre la imagen, editar recorte, rotación, separadores de carril (arrastrables), tipo de cada carril, zona de ruido y umbrales; botón "Redetectar carriles". Cambiar la spec con resultados existentes los marca como no vigentes (RF-17).
- **Revisión (RF-16):** confirmar, descartar o corregir cada elemento cuestionable; deshacer la última decisión; cada decisión guarda analista y fecha y genera un registro en `auditoria`.
- **Historial (RF-19, RF-20):** búsqueda y filtros por código, analista, descripción, fecha y estado; menos de 3 s con 5.000 análisis (RNF-REN-02); reabrir un análisis sin duplicarlo.
- **Respaldo (RF-26):** crear y restaurar un respaldo (base + archivos) en una carpeta elegida, con informe de archivos faltantes (RNF-FIA-02).
- Configuración: URL de la API, valores predeterminados (marcador, umbrales, carpeta y formatos). Al crear un análisis, los valores se **copian** a su especificación; no se referencian.

### 4.4 CLI de administración (`services/api/gelscope_admin`)

Comandos: `status` (cola, trabajo en curso, versión del modelo), `jobs list|show <jobId>`, `logs tail`, `purge --expired` y `purge <jobId>`. Lee `jobs.db` y `logs/`; no expone red.

### 4.5 Despliegue (`deploy/`)

- `Caddyfile`: dominio de ejemplo, TLS automático, `request_body max_size` acorde a 50 MiB, `reverse_proxy localhost:8000`.
- Unidad `systemd` para `uvicorn` con un solo worker.
- `DEPLOY.md`: requisitos de la VPS (Linux, **4 vCPU, 4 GB RAM, 20 GB de disco**; sin GPU), instalación de PyTorch **solo CPU**, carpeta `/opt/gelscope` con `jobs.db`, `tmp/` y `logs/`.
- La app de escritorio se empaqueta para Windows con `electron-builder` (instalador NSIS).

## 5. Plan de trabajo por fases

Trabaja en este orden. Al terminar cada fase: corre las pruebas, corrige hasta que pasen, haz un commit con un mensaje claro y resume en 3 a 5 líneas qué quedó hecho y qué falta. No avances con pruebas fallando.

| Fase | Entregable | Cómo se verifica |
|---|---|---|
| 0 | Estructura del monorepo, `CLAUDE.md`, linters (ruff, eslint) y scripts de desarrollo | `npm run lint` y `ruff check` sin errores |
| 1 | API con los 5 endpoints, cola persistente, purga y logs, usando un motor falso que devuelve un resultado fijo | `pytest` cubre idempotencia, cada código de error, cancelación, expiración, reanudación tras reinicio y que no quedan archivos en `tmp/` |
| 2 | `ClassicEngine` + peso molecular + cuestionables + mosaicos; `UNetEngine` opcional | Pruebas con geles sintéticos generados en el test (carriles y bandas gaussianas sobre fondo con ruido): detecta el número correcto de carriles y bandas y el peso interpolado tiene error menor a 15 % con marcador |
| 3 | Proceso principal de Electron: M1, M3, M4 y logger | Pruebas con Vitest: importación de TIFF de 16 bits, PNG y JPEG; rechazo de archivos corruptos; transacciones; CSV y PDF generados; respaldo y restauración sin referencias rotas |
| 4 | Interfaz completa (M5) conectada por IPC | Flujo manual de punta a punta contra la API local; prueba E2E con Playwright para Electron del flujo principal |
| 5 | CLI de administración y carpeta `deploy/` | `gelscope-admin status` y `purge` probados contra una `jobs.db` de prueba |
| 6 | Revisión final contra los criterios de la sección 6 | Lista de verificación en `docs/VERIFICACION_MVP.md` con evidencia de cada punto |

## 6. Criterios de finalización del MVP (SRS 4.5)

- La app se instala y ejecuta en Windows 10 y 11.
- Un analista importa una imagen, completa los datos y obtiene una respuesta del motor.
- Se muestran carriles, bandas, presencia o ausencia y peso molecular cuando hay un marcador válido.
- El analista corrige detecciones cuestionables y queda la trazabilidad de la revisión.
- El historial persiste tras reiniciar la app.
- La exportación genera PDF, CSV y PNG coherentes con el análisis vigente.
- La VPS elimina las copias temporales según la política definida.
- Un trabajo de 50 MB entrega resultado o error controlado en un tiempo razonable con 4 vCPU (registra los tiempos medidos en `VERIFICACION_MVP.md`).

## 7. Fuera de alcance

No implementes: autenticación, monitoreo automático de carpetas (E1), integración con la cámara (E2), historial compartido entre equipos (E5), análisis de intensidad o comparaciones (E4), entrenamiento de modelos, ni un panel web de administración. Si algo de esto parece necesario, pregúntalo antes.

## 8. Convenciones (escríbelas también en `CLAUDE.md`)

- Identificadores de código en inglés y con los nombres del contrato (`submitJob`, `saveResult`, `detectLanes`…). Textos de interfaz, mensajes de error al usuario y documentación en español.
- Coordenadas en píxeles de la imagen original, origen arriba a la izquierda. Fechas ISO 8601 con zona horaria. Identificadores UUID v4.
- Nunca devolver `null` para indicar un fallo: lanzar errores con nombre.
- Cualquier cambio a `openapi.yaml`, al esquema SQL o a una firma del contrato se propone primero y se documenta; no se cambia en silencio.
- Cada función pública lleva una prueba. Cada requisito implementado se anota con su ID (RF-xx o RNF-xx) en un comentario o docstring.

## 9. Cómo trabajar conmigo

- Antes de empezar la fase 0, lee los documentos de `docs/` y muéstrame en una lista breve las dudas o contradicciones que encuentres. Para lo que no bloquee, toma una decisión razonable, anótala en `docs/DECISIONES.md` y sigue.
- No inventes datos del laboratorio: si falta un valor (por ejemplo, los pesos del marcador), usa un valor de ejemplo claramente marcado como tal.
