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

## Fase 3 (proceso principal de Electron: M1, M3, M4, logger)

| # | Tema | Decisión |
|---|------|----------|
| D-30 | Cambios aditivos al contrato (a validar) | `ImageInfo.previewPath?` (PNG de 8 bits para la UI, D-09). `JobStatus` suma `task`, `queuePosition`, fechas y `retryAfterSeconds`. En la API tipada del renderer, `submitJob(jobId, task, analysisId, spec?)` recibe el id del análisis y el proceso principal resuelve la imagen (copia reducida para `lanes`) y la especificación, para que el renderer nunca pase rutas de archivo. `submitJob` de M1 conserva la firma del contrato. |
| D-31 | Anotaciones con rotación | Con `rotationDeg ≠ 0` las coordenadas de la API están en el recorte enderezado (D-21); el PNG anotado las dibuja sobre la imagen original, por lo que son aproximadas. Pendiente de resolver si se usa rotación real en los geles. |
| D-32 | Estado tras guardar resultado | `results_pending_review` si hay elementos pendientes; `reviewed` si no hay ninguno. Cualquier decisión posterior sobre un análisis `exported` lo devuelve a `reviewed`/`results_pending_review`. |
| D-33 | Qué es un pendiente | Cada banda cuestionable es un pendiente. Un carril marcado solo con `low_confidence_band` (derivado de sus bandas) no cuenta aparte; con `ambiguous_signal` o `marker_band_mismatch` sí. |
| D-34 | Rutas en SQLite | `imagen.ruta_local` guarda la ruta **relativa** a la carpeta de datos (con `/`), de modo que un respaldo restaurado en otra instalación no tenga referencias rotas. La vista previa y la miniatura se derivan de esa carpeta (`preview.png`, `thumb.png`). |
| D-35 | Respaldo | Carpeta `gelscope-respaldo-<fecha>/` con `manifest.json` (SHA-256 de cada archivo), `gelscope.db` (copia consistente con `VACUUM INTO`) e `imagenes/`. Restaurar **reemplaza** el historial actual, verifica huellas, informa faltantes/dañados y revierte si algo falla. |
| D-36 | Multipart | `metadata` y `spec` se envían como campos de texto con JSON (no como archivos): un `Blob` lleva `filename` y FastAPI/Starlette lo trataría como archivo. Verificado contra la API real en `tests/api-integration.test.ts`. |
| D-37 | CSV | Coma como separador y punto decimal. Columnas en español. Solo filas de banda (opción `includeEmptyLanes` para listar carriles sin bandas). BOM UTF-8 activado por defecto desde `exportAll`. Los textos que empiezan con `= + - @` se prefijan con `'` (inyección de fórmulas). |
| D-38 | PDF | Fuentes estándar de PDF (WinAnsi): no se usan caracteres fuera de esa codificación (p. ej. flechas). Plantilla propia mientras el laboratorio no defina la final (DP-04 del SRS). |
| D-39 | Dependencias nativas | `better-sqlite3` se compila con `npm rebuild`. Para ejecutar dentro de Electron hará falta `electron-rebuild` (fase 4/empaquetado). Los scripts de instalación de `electron` aún no están aprobados en npm. |

## Fase 4 (interfaz React + Playwright)

| # | Tema | Decisión |
|---|------|----------|
| D-40 | API del renderer (a validar) | Se agrega `getPreviewDataUrl(previewPath)` para mostrar la vista previa antes de crear el análisis. El proceso principal solo sirve `preview.png`/`thumb.png` dentro de `imagenes/`. |
| D-41 | Importación en dos tiempos | Al elegir el archivo se valida y copia (con vista previa); el análisis se crea al pulsar «Continuar». Las importaciones abandonadas se limpian al iniciar la app (`cleanupOrphanImages`). |
| D-42 | Propuesta de carriles | Al entrar a Especificar por primera vez se pide una propuesta automática (task = lanes). «Redetectar» se aplica sobre la especificación **actual** (no pisa ediciones hechas mientras se detecta) y permite «Volver a la propuesta anterior». |
| D-43 | Fuera del MVP en Configuración | «Gestión de analistas» y «JSON opcional» (SRS 3.1.1) no se implementaron: los nombres se sugieren desde el historial. Tampoco hay arrastrar y soltar archivos (el renderer con sandbox no conoce rutas). |
| D-44 | Vista de la rotación | La rotación se guarda y se aplica en el servidor; la vista no rota la imagen (las coordenadas siguen siendo las de la imagen original). |
| D-45 | ABI de better-sqlite3 | Vitest necesita el módulo compilado para Node y Electron el compilado para Electron. `npm run test:e2e` (en `apps/desktop`) compila, recompila para Electron, ejecuta Playwright y vuelve a dejarlo para Node. |
| D-46 | Carpeta de datos alternativa | `GELSCOPE_DATA_DIR` sustituye a `userData` (pruebas E2E y uso portátil). Los diálogos nativos se sustituyen en las pruebas con `dialog.showOpenDialog`. |

## Fase 5 (CLI de administración, deploy y empaquetado)

| # | Tema | Decisión |
|---|------|----------|
| D-47 | CLI | `python -m gelscope_admin` (o `gelscope-admin` si se instala el paquete). `status`, `jobs list\|show`, `logs tail`, `purge --expired` y `purge <jobId>`. Consulta en modo solo lectura; solo `purge` escribe. Códigos de salida: 0 ok, 1 error, 2 no encontrado. La versión del modelo se deduce de la configuración (no se carga el modelo). |
| D-48 | Caddy | `max_size 51MiB` (50 MiB de imagen + metadatos), TLS ≥ 1.2, solo se enruta `/v1/*`. **Sin probar en una VPS real** (no hay Caddy ni systemd en el entorno de desarrollo). |
| D-49 | Autenticación | Se mantiene sin autenticación (D-02); `DEPLOY.md` recomienda restringir por IP en el cortafuegos. |
| D-50 | Empaquetado | `npm run dist` (en `apps/desktop`) genera `release/Gelscope-Setup-<versión>.exe` (NSIS, x64, no «un clic», elegible el directorio). Electron fijado en versión exacta (lo exige electron-builder). Sin ícono propio ni firma de código (se usa el ícono de Electron). La app empaquetada (`win-unpacked`) pasa la prueba E2E (`GELSCOPE_EXE`). Instalar y ejecutar el instalador en Windows 10 y 11 limpios queda pendiente. |

## Correcciones de la auditoría independiente

| # | Tema | Decisión |
|---|------|----------|
| D-51 | Tope de píxeles y 413 (a validar) | `MAX_IMAGE_PIXELS` (por defecto 100 000 000). La API lee solo la cabecera (TIFF/PNG/JPEG) y responde `413 image_too_large` si lo supera. `openapi.yaml` solo define 413 para «tamaño máximo»: se usa el mismo código para píxeles. |
| D-52 | 415 por imagen ilegible o dimensiones distintas (a validar) | Si la cabecera no se puede leer, o `metadata.width/height` no coinciden con la imagen, la API responde `415 unsupported_media` y no encola el trabajo (antes: 202 y luego `failed`). |
| D-53 | `jobId` canónico | Se normaliza con `str(UUID(x))` (mayúsculas, llaves y guiones). GET/DELETE con un id mal formado responden 404 `job_not_found` (antes 422), coherente con el OpenAPI. |
| D-54 | Restauración | Antes de reemplazar el historial se guarda una copia en `respaldos/antes-de-restaurar/`. El manifiesto debe apuntar a `gelscope.db` y a rutas bajo `imagenes/`; las rutas de imagen de la base restaurada se validan. `RestoreReport.previousBackup` (campo aditivo). |
| D-55 | Salir de «Procesando» | Cancela el trabajo en el servidor y restaura el estado del análisis. El `jobId` se genera antes de enviar y un envío fallido se reintenta con el mismo id; un fallo o expiración del servidor exige un id nuevo («Analizar de nuevo»). |
| D-56 | Pesos escritos a mano | Coma pegada a dígitos = decimal; separadores: espacio, «;» o «, ». Los pesos del marcador deben ir de mayor a menor. |
| D-57 | Decisiones de revisión | `getAnalysis`, «Deshacer» y el PDF consideran solo las del resultado vigente; la auditoría las conserva todas. |

## Segunda auditoría

| # | Tema | Decisión |
|---|------|----------|
| D-58 | Tope de memoria por tamaño decodificado (a validar) | Además de `MAX_IMAGE_PIXELS`, `MAX_DECODED_BYTES` (400 MB por defecto) limita `ancho × alto × canales × bytes por muestra`, leído de la cabecera. Responde `413 image_too_large`. Una «bomba de descompresión» de Pillow también da 413 (antes 415). Medido: el peor caso permitido usa ≈1,2 GB (motor clásico, imágenes sintéticas). |
| D-59 | `MemoryMax=3G` en systemd | Red de seguridad: si el proceso se descontrola, systemd lo reinicia en vez de agotar la VPS. No sustituye a los topes de D-58. |
| D-60 | Reescalado de la especificación (A3) | En la propuesta de carriles (`task=lanes`) el proceso principal envía la especificación en coordenadas de la copia reducida (`rescaleSpec(spec, 1/scale)`) y reescala el resultado al volver. El redondeo introduce hasta ±scale/2 px por coordenada. |
| D-61 | Cancelación | `cancelAnalysis` es idempotente por `jobId` (la segunda llamada espera a la primera): evita que un envío que termina después de cancelar pise el estado previo del análisis. Los errores 413/415/422/409 del servidor son permanentes: no se ofrece «Reintentar». |
| D-62 | Rutas de imagen y pesos | `imagen.ruta_local` debe tener exactamente la forma `imagenes/<carpeta>/<archivo>`; «Eliminar» valida antes de borrar. Los pesos del marcador ambiguos o inválidos (`1.500`, `10000,5000,3000`, `1e3`) se informan y bloquean el análisis en vez de adivinarse. |

## Geles reales y GelGenie

| # | Tema | Decisión |
|---|------|----------|
| D-63 | Pesos de GelGenie | Se probó `mattaq/GelGenie-Universal-Dec-2023` (checkpoint de 172 MB; red `smp.Unet("resnet18", 1 canal, 2 clases)`, bandas más claras que el fondo, imagen en [0, 1]). Los checkpoints guardan `{network, optimizer, scheduler, epoch}`: `extract_state_dict` lee `network` y los formatos habituales. Se cargó con `weights_only=False` en la primera versión; **D-68 lo reemplaza** por `weights_only=True` por defecto. Los pesos **no** se incluyen en el repositorio. |
| D-64 | Carriles para `UNetEngine` | La U-Net solo segmenta bandas. Los carriles se infieren con una rejilla regular (`engine/lanes.py`): las componentes se extienden en horizontal sobre la imagen (la máscara a veces marca solo el borde de la banda), se agrupan por solapamiento, el paso se estima como el menor valor compatible con las distancias entre grupos y no menor a 1,05× el ancho de banda, se afina por mínimos cuadrados y la rejilla se extiende hasta los bordes del gel (existen carriles vacíos). Se quitan las ranuras de pocillos marcadas como bandas (fila más alta alineada en ≥60 % de los carriles) y se unen bandas partidas. Los separadores del analista siguen mandando. |
| D-65 | Pocillos | La fase de los pocillos solo **afina** la de las bandas cuando ambas difieren menos de 0,2 pasos; por sí sola no es fiable (en las 3 fotos JPEG probadas las ranuras tienen ~1 % de contraste). No se usó en ninguna de esas fotos. |
| D-66 | Cambio de comportamiento | Con `UNetEngine` y sin separadores, el número de carriles ya no es «grupos con bandas» sino la rejilla completa (incluye vacíos). |
| D-67 | `/v1/health` degradado | Si `MODEL_PATH` está definido pero el modelo no existe o no carga, la API sigue con `ClassicEngine` pero `/v1/health` responde `status: "degraded"` con `warning` (motivo). **Cambio aditivo a `openapi.yaml`:** campo opcional `warning` en `HealthInfo` (el valor `degraded` ya estaba definido). El motor clásico no sirve con fotos reales (VERIFICACION §8.2), por eso no debe verse como «ok». |
| D-68 | Carga segura de pesos (**reemplaza** lo dicho en D-63 sobre `weights_only=False`) | `torch.load` usa `weights_only=True` (acepta los checkpoints de GelGenie: `network`, `optimizer`, `scheduler`, `epoch`). Un pickle que lo requiera se rechaza, salvo `MODEL_ALLOW_UNSAFE_PICKLE=1`. `MODEL_SHA256` (opcional) se verifica antes de abrir el archivo. Motivo: un `.pth` es un pickle y cargarlo completo ejecuta código con los permisos del servicio (auditoría 3, N-1). Recomendado: `.pth` de solo lectura y propiedad de root. |
| D-69 | Paso entre carriles en geles de pocos carriles | El tope del paso es `min(0,5·ancho, max(0,2·ancho, 4·ancho de banda))` en vez de 0,2·ancho: con 2 a 4 carriles que ocupan la imagen el paso supera el 20 % y la rejilla salía mal (auditoría 3, N-3). Los separadores duplicados del analista se descartan en `UNetEngine`. |
| D-71 | Ajustes tras revisar D-67..D-69 | (a) Si el paso elegido deja a la banda con menos del 50 % del carril, entre los pasos con error casi igual (±0,02) se prefiere el que da ≈75 % (evita tomar un múltiplo con carriles alternos vacíos; las 3 fotos reales no cambian). (b) El `warning` de `/v1/health` se limita al tipo de error y a la primera línea (≤150 caracteres); el detalle va al registro. (c) Un `.pth` corrupto se distingue de uno con código (`Unsupported global`). (d) `MODEL_SHA256` se normaliza (`strip`, minúsculas). (e) La app de escritorio muestra «Modelo no cargado» (insignia ámbar) cuando `status` es `degraded`. |
| D-72 | Correcciones de la auditoría 4 (tanda 1) | (a) `drop_well_row` solo quita la fila alineada si está a menos del 8 % de la altura del borde superior del gel; antes borraba bandas reales alineadas (mismo amplicón en todos los carriles). Sin la imagen (`gray=None`) no se quita nada. No se emite aviso al descartar la fila (pendiente). (b) El desempate `BAND_FILL` (D-71) no se aplica con ≥4 intervalos todos iguales al paso (duplicaba carriles con bandas angostas), y el tope del paso es inclusivo. (c) El bucle del ejecutor no muere con un error transitorio de SQLite: reintenta con espera creciente y marca como `failed` lo que quedó en `running`; `/v1/health` responde `degraded` si el bucle no está activo. |
| D-73 | Auditoría 4, tanda 2 | (a) La API valida la spec contra la imagen declarada y responde 422 `invalid_spec`: `crop`/`noiseZone` dentro de la imagen, `laneSeparatorsX` únicos y con 0 < x < ancho, índices de `lanes` sin repetir. **Cambio al contrato (tope, restrictivo):** `laneCount` ≤ 200 y `laneSeparatorsX`/`lanes` ≤ 200 elementos (openapi `maximum`/`maxItems`) para que una solicitud no acapare el único ejecutor. (b) Los errores de lectura de imagen ya no incluyen el mensaje de PIL/tifffile (traía la ruta de `tmp/<jobId>/`); el detalle va al registro. (c) Procesando: «Analizar de nuevo» restablece el estado terminal, de modo que salir de la vista cancela el trabajo. (d) El estado de /health no cambia con el motor clásico por defecto (es el motor de desarrollo y de las pruebas); la app muestra «⚠ no apto para fotos reales» en la barra y en Configuración cuando el modelo es `gelscope-classic`. |
| D-74 | Rotación en el marco original (**reemplaza** D-21, D-31 y D-44) | Con `rotationDeg ≠ 0` el motor endereza el recorte (`ndimage.rotate`, centro (n-1)/2) y devuelve todo en píxeles de la imagen original (`engine/rotation.py`): las cajas de **bandas** son la envolvente de la caja girada de vuelta y `yCenter` se transforma; la caja del **carril** usa su extensión horizontal donde la tira inclinada cruza la fila central del recorte (aproximación: en los extremos se desvía ±(alto/2)·tan θ). Los `laneSeparatorsX` de la spec están en la imagen original y se convierten al marco enderezado con la misma convención. La zona de ruido se aplica antes de girar. La vista previa no se gira (D-44 sigue en cuanto a eso). Prueba de posición con un gel sintético inclinado. |
| D-75 | Auditoría 4, tanda 5 (robustez) | (a) El cliente traduce por estado HTTP las respuestas sin problem+json (413→`ImageTooLargeError`, 415, 409, 422); así el 413 de Caddy ya no ofrece «Reintentar» en vano. (b) `saveResult` valida que las dimensiones del resultado coincidan con la imagen del análisis, que las cajas sean finitas y estén dentro de ella, y que el trabajo no pertenezca a otro análisis; **no** compara la huella de la spec (`resultado_obsoleto = 0` se mantiene). (c) La API reserva el `jobId` durante la subida (`TempStore.reserve`): la purga de huérfanos no la barre y una segunda subida con el mismo `jobId` recibe 503 con `Retry-After: 1`; el CLI `purge --expired` respeta carpetas modificadas hace menos de 120 s. (d) `JobRunner.stop()` pide cancelar el trabajo en curso y espera al hilo del motor (10 s) antes de cerrar la base. (e) Al abrir la app, `reconcileInterrupted` devuelve a su estado los análisis «processing» (draft o revisión según tengan resultado), pasa los trabajos queued/running a cancelled y los cancela en el servidor. (f) Una sola instancia de la app por carpeta de datos, aviso de error si falla el arranque, y `ELECTRON_RENDERER_URL` solo se respeta sin empaquetar. |
| D-76 | Auditoría 4, pendientes bajos | (a) Los errores del framework (ruta inexistente → 404, método → 405, campo multipart > 1 MB → 400) y las excepciones no controladas (500, sin el texto de la excepción) salen como problem+json. **Sin cambio de esquema:** `code` usa el enum existente (404 → `job_not_found`, otros 4xx → `invalid_spec`, 5xx → `model_error`); los estados 400 y 405 no estaban documentados en openapi. (b) `jobId` debe ser UUID v4 (422 si no): sin autenticación es la única barrera de acceso al resultado. (c) El registro de la API usa fecha ISO 8601 con zona. (d) `ClassicEngine` ya no lanza una excepción cruda con imágenes de 1 px de alto o ancho (`sharpness_ratio` devuelve 0 y el motor da su error con nombre). (e) El peso del marcador conocido se redondea a 2 decimales. (f) CLI: `logs tail -n 0` no imprime todo y `--limit` negativo se trata como 0. (g) `saveDefaults` valida el marcador (≥ 2 pesos positivos, unidad) y los formatos de exportación; Configuración vuelve a leer la configuración y la salud tras restaurar un respaldo. |
| D-77 | `laneCount` en la U-Net y normalización de intensidad | (a) `UNetEngine` respeta «Esperados» (`laneCount`): si la rejilla tiene carriles de más conserva la ventana de `n` consecutivos que cubre más área de bandas (las bandas fuera se descartan); si tiene de menos, añade carriles en el extremo con más espacio, al mismo paso. Probado con `2.jpg`: con 12 devuelve 12. Los separadores del analista siguen teniendo prioridad. (b) Los enteros sin signo se normalizan por la profundidad real (8, 10, 12, 14 o 16 bits, según el máximo) y no por el tipo: un TIFF de 12 bits en uint16 ya no queda en [0, 0,06] y un RGB de 8 bits no se estira por rango. Las imágenes float o int con signo siguen normalizándose por rango; NaN/infinito dan error con nombre. Una imagen de 16 bits muy tenue (máximo < 16384) se estira a su profundidad aparente. (c) La vista previa de la app aplica el mismo criterio (antes `>> 8` dejaba casi negro un TIFF de 12 bits). |
| D-78 | Aviso de uso y de HTTP | Resultados muestra la leyenda «Gelscope es una herramienta de apoyo…» (SRS 3.4, antes solo en el PDF y el INSTRUCTIVO). Configuración avisa si la URL de la API es `http://` hacia un equipo que no es local (RNF-SEG-01); no la bloquea, porque el ambiente local usa `http://localhost`. |
| D-79 | Reclasificar carriles en Resultados (RF-09) | Todo carril, también uno automático y sin dudas, muestra «Corregir tipo» en Resultados; usa la decisión `correct` existente (queda `corregido`, analista y fecha, y se puede deshacer). Cambiar el tipo no recalcula pesos moleculares ni bandas: para eso hay que cambiarlo en Especificar y reanalizar. Sin cambios de contrato ni de esquema. |
| D-80 | Cierre de pendientes (IPC, copias previas, resultado obsoleto) | (a) El renderer solo puede leer o escribir en rutas que el usuario eligió en un selector nativo durante la sesión (`importImage`, `validateImage`, `backupHistory`, `restoreHistory` y `exportAll.destFolder`); `exportAll` acepta además la carpeta predeterminada guardada en Configuración. Las rutas deben ser absolutas y sin NUL. (b) Sin permisos del navegador (`setPermissionRequestHandler`/`CheckHandler` deniegan todo) y solo el marco principal de la ventana puede llamar a la API. (c) Las copias `respaldos/antes-de-restaurar` conservan las 3 más recientes (`pruneBackups`). (d) Si la especificación cambió mientras corría el trabajo, `saveResult` deja el resultado como no vigente (huella enviada vs. vigente, en memoria durante la sesión). |
| D-81 | Dependencias de Python fijadas | `requirements.txt` pasa a `==` con las versiones probadas (Python 3.12) y no incluye pytest/httpx/ruff, que van a `requirements-dev.txt`; `requirements-model.txt` fija `segmentation-models-pytorch==0.5.0` y la guía fija `torch==2.14.1`. |
| D-82 | API en Docker | `services/api/Dockerfile` (python:3.12-slim, usuario 10001, un solo worker) y `deploy/docker-compose.yml` (volumen `gelscope-data`, pesos montados de solo lectura, `mem_limit: 3g`, rootfs de solo lectura, sin capacidades, puerto solo en 127.0.0.1; Caddy opcional con el perfil `proxy`). La U-Net se activa con `WITH_MODEL=1` y exige instalar `torchvision==0.29.1` desde el índice CPU junto con `torch`: con el torchvision de PyPI falla con «operator torchvision::nms does not exist» y la API queda `degraded` (ahora fijado en Dockerfile, requirements-model y guías). |
| D-83 | Tipo de carril lo define el analista | El motor no adivina cuál es el carril del marcador (p. ej. «el que tiene más bandas»): propone el carril 1 como marcador y el analista corrige el tipo de cada carril en Especificar antes de analizar (o en Resultados, D-79). Se descartó la propuesta automática porque una muestra con estelas o muchas bandas también podría confundirse con la escalera. |
| D-70 | Firmas reales de M5 (documentación posterior, auditoría 3, N-7) | El orquestador del renderer expone `cancelAnalysis(analysisId, jobId)`, `requestLaneProposal(analysisId, spec, opts)`, `reviewItem(analysisId, itemId, action, analyst, value?)`; el IPC expone `saveSpec(analysisId, spec, analyst?)`. Difieren de la tabla de `contrato_de_funciones_v0.1.md` (que además menciona `X-API-Key`/`Unauthorized`, retirados por D-02). Vigentes las del código; el contrato queda como referencia histórica. |
