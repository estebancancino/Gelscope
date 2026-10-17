# Gelscope MVP — Decisiones tomadas

Registro de decisiones razonables tomadas ante dudas o contradicciones que no bloquean el trabajo. Cualquier cambio a `openapi.yaml`, al esquema SQL o a una firma del contrato se **propone** aquí antes de aplicarse.

## Decisiones

| # | Tema | Decisión |
|---|------|----------|
| D-01 | Ubicación del repo | El monorepo se crea en la carpeta raíz del kit (padre de `docs/`), con `git init`. `docs/` no se modifica salvo este archivo y `VERIFICACION_MVP.md`. |
| D-02 | Autenticación | Se ignora `X-API-Key` y `Unauthorized` del contrato de funciones; el OpenAPI ya no los tiene. |
| D-03 | `DELETE /v1/jobs/{id}` | Trabajo existente (incluso ya cancelado o expirado) → 200 idempotente. Solo un `jobId` que nunca existió → 404 (según `openapi.yaml`). La fila de metadatos se conserva hasta 24 h tras expirar para poder responder 410 en vez de 404. |
| D-04 | Unidad del peso molecular | Pendiente del laboratorio (contrato, "Pendientes"). Se usa la unidad que traiga `spec.marker.unit` (`bp` o `kDa`); el motor no asume ninguna. |
| D-05 | Marcador por defecto | Valor de ejemplo, **no real**: "Marcador de ejemplo (NO REAL)", `bp`, `[10000, 5000, 3000, 1000, 500]`. Se marca así en la configuración. |
| D-06 | Unidad del marcador en SQLite | El esquema solo tiene `marcador_nombre` y `marcador_escala_json`. La unidad y los pesos se guardan juntos en `marcador_escala_json` como `{"unit":"bp","weights":[...]}`. Sin cambiar el esquema. |
| D-07 | `itemId` de `ReviewDecision` | El esquema separa `carril_id` y `banda_id`. El `itemId` de la API tipada es `"lane:<id>"` o `"band:<id>"` y M3 lo traduce. |
| D-08 | `Band.id` | El `id` textual de la API (`b-1-1`) no se guarda; se regenera al leer como `b-<indiceCarril>-<orden>`. |
| D-09 | Vista previa de TIFF | Los navegadores no muestran TIFF/16 bits. M3 genera una vista previa PNG de 8 bits (sharp) en `imagenes/`; la UI solo recibe esa ruta vía preload. |
| D-10 | Copia reducida (`task=lanes`) | PNG con el lado mayor a 2048 px; las coordenadas devueltas se reescalan a la imagen original en M5/M1. |
| D-11 | Motor por defecto | `ClassicEngine`; en `/v1/health` aparece como `model.name = "gelscope-classic"`. `UNetEngine` solo si existe `MODEL_PATH`. |
| D-12 | Códigos de `reasons` | `low_confidence_band`, `below_questionable_threshold`, `outside_marker_range`, `ambiguous_signal`. Los códigos de advertencia son los del OpenAPI. |
| D-13 | Tiempo objetivo | RNF-REN-01 exige 60 s para 25 MB y el SRS deja pendiente el tiempo para 50 MB (DP-04). Se mide y se registra en `VERIFICACION_MVP.md`; no se fija un umbral propio. |
| D-14 | Orquestador M5 | Vive en el renderer pero toda E/S (red, disco, SQLite) pasa por IPC/preload hacia M1, M3 y M4 en el proceso principal. |
| D-15 | Dependencias de entorno | Python 3.12 disponible. Node.js/npm **no estaban instalados** al iniciar; ver pregunta abierta. |

## Dudas y contradicciones detectadas

1. **Node.js no está instalado** en esta máquina: bloquea fases 0 (parte JS), 3 y 4.
2. `ruff` no está instalado (se instala con `pip` en un entorno virtual).
3. El contrato de funciones menciona `X-API-Key`/`Unauthorized` y `saveResult` desde M1: corregido por el prompt (D-02).
4. El esquema SQL no almacena `task`, dimensiones del resultado ni `Band.id` (D-08); `appliedSpec` se reconstruye desde `especificacion`.
5. RNF-REN-01 habla de 25 MB/60 s y el prompt fija 50 MiB (D-13).
6. Pendientes del contrato sin resolver: bp vs kDa (D-04), cajas vs máscaras (se usan cajas), validación del reparto.
7. Plantilla final del PDF y periodicidad del respaldo siguen abiertas (DP-04/DP-05 del SRS); se usa una plantilla propia y respaldo manual.

## Fase 1 (API)

| # | Tema | Decisión |
|---|------|----------|
| D-16 | SHA-256 distinto o formato declarado distinto del real | `415 unsupported_media` (el OpenAPI no define otro código para una imagen que no corresponde a sus metadatos). |
| D-17 | Resultado en la VPS | `jobs.db` guarda solo metadatos; el resultado vive en `tmp/<jobId>/result.json` hasta `DELETE` o expiración. La imagen se borra al terminar el ciclo (completado, fallido o cancelado). |
| D-18 | `DELETE` de un trabajo completado | Conserva `state=completed`, borra los datos; `GET result` posterior devuelve `410`. |
| D-19 | Arranque del servidor | `uvicorn gelscope_api.main:create_app --factory` (sin objeto `app` global, para no crear carpetas al importar). Se agrega `MAX_PENDING_JOBS` (50): cola llena → `503`. |
| D-20 | Firma del motor | `Engine.analyze(image: Path, ...)` recibe la ruta del archivo, no los bytes, para poder leer por mosaicos. |

## Fase 2 (motor)

| # | Tema | Decisión |
|---|------|----------|
| D-21 | Rotación | Con `rotationDeg ≠ 0` el motor endereza el recorte y las coordenadas devueltas se expresan en ese recorte (más el desplazamiento del recorte). Sin rotación son exactamente las de la imagen original. |
| D-22 | `bandThreshold` | Una banda se detecta si su prominencia es ≥ `bandThreshold` × la mayor prominencia de todo el gel. La confianza combina esa fuerza relativa (70 %) y la relación señal/ruido (30 %). |
| D-23 | Tipo de carril propuesto | Sin `spec.lanes`: todos `sample`, salvo el carril 1 que es `marker` si la spec trae `marker`. |
| D-24 | Señal con `task=lanes` | No se detectan bandas; los carriles `sample/control/marker` se informan `present`. |
| D-25 | Códigos de `reasons` | Banda: `below_questionable_threshold`, `outside_marker_range`. Carril: `low_confidence_band`, `ambiguous_signal`, `marker_band_mismatch`. |
| D-26 | `questionableCount` | Bandas cuestionables más carriles marcados que no tienen una banda cuestionable (no se cuenta dos veces). |
| D-27 | Emparejar marcador | Más bandas que pesos: se usan las más intensas. Menos bandas (≥ 3): ventana contigua de pesos con mejor ajuste. R² mínimo 0.9 entre posición y log10(peso); si no, `no_valid_marker`. Bandas fuera del rango del marcador se extrapolan y se marcan cuestionables. |
| D-28 | Calidad | Heurísticas (saturación > 1 % de píxeles en el máximo; desenfoque por gradiente relativo < 0.05; banda a < 1 % del borde superior/inferior o señal pegada a los bordes laterales = gel incompleto). Hay que calibrarlas con imágenes reales. |
| D-29 | Mosaicos | `tiling.py` (1024 px, solape 64, promedio en solapes, cancelación entre mosaicos) lo usa `UNetEngine`; `ClassicEngine` opera con perfiles y no lo necesita. `UNetEngine` carga torch solo si hay `MODEL_PATH`. |
