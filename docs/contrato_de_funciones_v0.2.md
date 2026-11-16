# Gelscope — Contrato de funciones v0.2

v0.1: Oct 9, 2026 · @tefi · v0.2: alineada con el código (ver D-84)

> **Cambios respecto a v0.1** (el código ya los tenía; el documento no): sin `X-API-Key` ni `Unauthorized` (D-02, la API no tiene autenticación); firmas de M1 (a nivel IPC) y M5 como están implementadas (D-70); `saveSpec`, `saveResult` y `saveDecision` devuelven valores; funciones de M3 añadidas (`undoLastDecision`, `countAnalyses`, `setStatus`, `updateNotes`, `recordJob`, `backupHistory`, `restoreHistory`, `getImageDataUrl`); errores de validación de rutas (`PathNotGranted`) y de geometría en `saveResult`. La fuente de verdad de las firmas es `apps/desktop/src/shared/ipc.ts`. Esta versión sustituye a `contrato_de_funciones_v0.1.md`, que queda como referencia histórica.

## Propósito y convenciones

Este contrato reparte Gelscope por funciones, no por endpoints: los 5 endpoints de la VPS quedan encapsulados en un solo módulo y el resto del trabajo vive en la app de escritorio. Cada función tiene un responsable, y los demás programan contra su firma sin esperar la implementación.

**Cómo leer cada función**

- **Firma**: nombre, parámetros y retorno, en notación tipo TypeScript (se adapta al lenguaje final).
- **Pre / Post**: qué debe cumplirse antes de llamarla y qué garantiza al terminar.
- **Errores**: excepciones con nombre; nunca se devuelve `null` para indicar fallo.
- **RF / RNF**: requisitos del SRS 0.1.0 que cubre.
- **Usada por**: módulo que la consume (la dependencia que hay que coordinar).

**Reglas comunes**

1. Coordenadas siempre en píxeles de la imagen original, origen arriba a la izquierda (igual que el contrato OpenAPI).
2. Fechas en ISO 8601 con zona horaria; identificadores en UUID v4.
3. Ninguna función de UI accede directo a SQLite ni a la red: pasa por los módulos 3 y 1.
4. Un cambio de firma se acuerda en equipo y sube la versión de este documento.

## Tipos compartidos

Estos tipos son lo primero que se acuerda: conectan el trabajo de los cuatro. Salen del modelo lógico de datos (SRS 4.1) y del bloque de resultado del contrato OpenAPI.

| Tipo | Campos principales | Dueño |
| --- | --- | --- |
| `Analysis` | id, sampleCode, analyst, createdAt, description?, notes?, status, modelVersion?, stale | Cristóbal |
| `ImageInfo` | localPath, format (tiff/png/jpeg), width, height, sha256, importedAt | Cristóbal |
| `Spec` | crop, rotationDeg, laneCount, laneSeparatorsX\[\], lanes\[{index, type}\], noiseZone?, bandThreshold, questionableThreshold, marker? | Stephanie |
| `Lane` | index, box, type (marker/control/sample/empty/excluded), signal, confidence, questionable, reasons\[\], bands\[\] | Felipe |
| `Band` | id, laneIndex, box, yCenter, confidence, molecularWeight?, questionable, reasons\[\], decision? | Felipe |
| `AnalysisResult` | model{name, version}, image{width, height}, appliedSpec, lanes\[\], summary, warnings\[\] | Esteban |
| `JobStatus` | jobId, state, stage, progress (0–1), cancellable, expiresAt?, error? | Esteban |
| `ReviewDecision` | itemId, action (confirm/discard/correct), newValue?, analyst, decidedAt | Stephanie |
| `ExportRequest` | analysisId, formats\[\], destFolder, csvBom?, csvDialect? (D-86) | Esteban |
| `AuditEntry` | action, analyst, at, oldValue, newValue | Cristóbal |

**Estados de `Analysis.status`**: `draft` → `processing` → `results_pending_review` → `reviewed` → `exported`. Si se edita la `Spec` con resultados ya recibidos, `stale = true` (RF-17).

**Estados de `JobStatus.state`** (iguales a la API): `queued`, `running`, `completed`, `failed`, `cancelled`, `expired`.

## Módulos y funciones

Son seis módulos; los dos primeros viven en la VPS o hablan con ella, los otros cuatro en la app de escritorio.

### M1 · Cliente API (escritorio) — Esteban

Único punto de la app que habla con la VPS. Envuelve los 5 endpoints (sin autenticación, D-02), maneja reintentos y traduce `problem+json` a errores con nombre.

| Función | Pre | Post | Errores | RF / RNF | Usada por |
| --- | --- | --- | --- | --- | --- |
| `checkHealth(): HealthInfo` | Ninguna | Devuelve versión de API y modelo, formatos y límites | `NetworkError`, `ServiceUnavailable` | RNF-DIS-02 | M5 (al abrir la app) |
| `submitJob(jobId, task, image: ImageInfo, metadata?, spec?): JobAccepted` (cliente M1; por IPC: `submitJob(jobId, task, analysisId, spec?): {accepted, scale}`, M1 elige la copia reducida para `lanes`) | Imagen validada; `spec` obligatoria si `task = full` | Trabajo aceptado (202); repetir con los mismos datos no duplica | `ImageTooLarge`, `UnsupportedMedia`, `InvalidSpec`, `JobConflict`, `ServiceUnavailable`, `NetworkError` | RF-06, RNF-DIS-02 | M5 |
| `getJobStatus(jobId): JobStatus` | Trabajo creado | Estado, etapa y progreso; respeta `Retry-After` | `JobNotFound`, `NetworkError` | RF-07 | M5 (polling) |
| `getJobResult(jobId, scale?): AnalysisResult` | `state = completed` | Resultado validado campo por campo contra el esquema OpenAPI (tipos, enteros, rangos 0–1, códigos de aviso); `scale` reescala a la imagen original | `JobNotReady`, `JobExpired`, `InvalidResponse` | RF-08 a RF-15 | M5 |
| `cancelJob(jobId): void` | Ninguna | Trabajo cancelado o datos remotos eliminados; idempotente | `NetworkError` | RF-07, RF-27 | M5 |

**Regla clave**: después de `getJobResult`, M5 llama a `saveResult` (M3) y solo entonces a `cancelJob` para borrar la copia remota.

### M2 · Backend y modelo (VPS) — Felipe, con Esteban en la API

Esteban implementa los handlers HTTP y la cola de trabajos; Felipe, las funciones de inferencia que esos handlers llaman.

> **Nota v0.2:** las funciones de inferencia de la tabla son las **etapas lógicas** del motor, no funciones públicas con esos nombres. La interfaz implementada es `Engine.analyze(image, spec, task, on_progress, is_cancelled) -> AnalysisResult` (`services/api/gelscope_api/engine/base.py`; `ClassicEngine`, `UNetEngine`, `FakeEngine`). `purgeJob`/`purgeExpired` son `temp_store.purge_job`/`purge_expired`; `runJob` es `JobRunner`.

| Función | Pre | Post | Errores | RF / RNF | Responsable |
| --- | --- | --- | --- | --- | --- |
| `preprocess(image, spec): Tensor` | Imagen legible | Recorte y rotación aplicados | `InvalidImage` | RF-10 | Felipe |
| `detectLanes(img, spec?): Lane[]` | Imagen preprocesada | Carriles ordenados con caja y confianza | `ModelError` | RF-08 | Felipe |
| `classifyLanes(lanes, spec?): Lane[]` | Carriles detectados | Tipo propuesto; si `spec.lanes` trae tipos, se respetan | — | RF-09 | Felipe |
| `detectBands(img, lanes, spec): Band[]` | Carriles válidos | Bandas con posición y confianza; ignora `noiseZone` y excluidos | `ModelError` | RF-12, RF-13 | Felipe |
| `estimateMolecularWeight(bands, marker?): Band[]` | — | Peso en bandas si hay marcador válido; si no, `null` + `no_valid_marker` | — | RF-14 | Felipe |
| `flagQuestionable(lanes, threshold): Lane[]` | — | Marca `questionable` con motivos | — | RF-15 | Felipe |
| `checkImageQuality(img): Warning[]` | — | Advierte saturación, desenfoque o gel incompleto | — | Otros req. | Felipe |
| `runJob(jobId)` | Trabajo en cola | Ejecuta las etapas y actualiza `stage` y `progress` | — | RF-07 | Esteban |
| `purgeJob(jobId)` / `purgeExpired()` | — | Sin archivos temporales tras el plazo | — | RF-27, RNF-SEG-02 | Esteban |

### M3 · Importación y persistencia local — Cristóbal

| Función | Pre | Post | Errores | RF / RNF | Usada por |
| --- | --- | --- | --- | --- | --- |
| `validateImage(path): ImageInfo` | Ruta existente | Formato, dimensiones y SHA-256 verificados | `UnsupportedFormat`, `EmptyFile`, `CorruptImage` | RF-01, RF-02 | M5 |
| `importImage(path): ImageInfo` | Imagen válida | Copia en la carpeta administrada; `localPath` apunta a la copia | `StorageError` | RF-03 | M5 |
| `createAnalysis(image, meta): Analysis` | `sampleCode` y `analyst` no vacíos | Registro `draft` con fecha automática | `ValidationError` | RF-04 | M5 |
| `saveSpec(analysisId, spec, analyst?): {stale}` | Análisis existente | Spec guardada; si había resultados, `stale = true` | `StorageError` | RF-10, RF-17 | M5 |
| `saveResult(analysisId, result): {resultId}` | Resultado válido, con las dimensiones y cajas dentro de la imagen del análisis y un trabajo propio | Guardado transaccional; `stale = false` (o no vigente si la spec cambió mientras corría) | `StorageError`, `ValidationError` | RF-18, RNF-FIA-01 | M1/M5 |
| `saveDecision(decision): {id}` | Ítem existente | Decisión + `AuditEntry` guardadas | `StorageError` | RF-16 | M5 |
| `listAnalyses(filters, page): Summary[]` | — | Lista paginada; < 3 s con 5.000 análisis | — | RF-19, RNF-REN-02 | M5 |
| `getAnalysis(id): AnalysisDetail` | — | Análisis completo con imagen, spec, resultado y revisiones | `NotFound` | RF-20 | M4, M5 |
| `deleteAnalysis(id)` | Confirmación en UI | Borra registro y copia local, no los exportados | `NotFound` | Otros req. | M5 |
| `listAnalystNames(prefix): string[]` | — | Coincidencias sin duplicados | — | RF-05 | M5 |
| `undoLastDecision(analysisId, analyst): ReviewDecisionRecord` | Hay una decisión previa | Revierte la última decisión y la audita | `StorageError` | RF-16 | M5 |
| `countAnalyses(filters?): number` | — | Total con los filtros (paginación) | — | RF-19 | M5 |
| `setStatus(analysisId, status)` / `updateNotes(analysisId, {description?, notes?})` | Análisis existente | Actualiza estado o notas | `NotFound`, `StorageError` | RF-17, RF-20 | M5 |
| `recordJob(job)` | — | Registra el trabajo enviado (historial) | `StorageError` | RF-07 | M5 |
| `backupHistory(dest)` / `restoreHistory(src)` | Ruta elegida en un selector nativo | Copia o restaura el historial; antes de restaurar guarda una copia (se conservan las 3 últimas) | `StorageError`, `PathNotGranted` | DP-05 | M5 |
| `getImageDataUrl(analysisId, 'preview' \| 'thumb'): string` | Análisis con imagen | Data URL PNG de 8 bits | `NotFound` | RF-02 | M5 |
| `backupHistory(dest): BackupReport` | Carpeta escribible | Archivo con BD e imágenes | `StorageError` | RF-26 | M5 |
| `restoreHistory(src): RestoreReport` | Respaldo compatible | Registros restaurados; reporta faltantes | `IncompatibleBackup` | RF-26, RNF-FIA-02 | M5 |

### M4 · Exportación — Esteban

Trabaja solo con datos locales, así funciona sin conexión (RNF-DIS-01).

| Función | Pre | Post | Errores | RF / RNF |
| --- | --- | --- | --- | --- |
| `renderAnnotated(detail): Image` | Resultado vigente | Imagen con carriles, bandas, marcador, ruido y leyenda; estados no solo por color | — | RF-23, RNF-USA-02 |
| `exportPdf(detail, dest): FilePath` | `stale = false` | PDF con muestra, imagen anotada, resultados, revisiones, notas y versión del modelo | `ExportError` | RF-21 |
| `exportCsv(detail, dest): FilePath` | `stale = false` | CSV UTF-8, una fila por banda, con encabezados | `ExportError` | RF-22 |
| `exportPng(detail, dest): FilePath` | `stale = false` | PNG anotado | `ExportError` | RF-23 |
| `exportAll(req): ExportReport` | Carpeta elegida | Archivos creados y estado `exported` registrado | `ExportError` | RF-24 |

### M5 · Interfaz y flujo — Stephanie

Orquesta todo: no guarda ni llama a la red por su cuenta, usa M1, M3 y M4.

| Función | Qué hace | RF / RNF |
| --- | --- | --- |
| `startAnalysis(path, meta)` | Valida, importa y crea el análisis | RF-01 a RF-04 |
| `requestLaneProposal(analysisId, spec, opts)` | `submitJob` con `task = lanes` y carga la propuesta en Especificar | RF-08, RF-11 |
| `runFullAnalysis(analysisId)` | Envía, hace polling, guarda resultado y borra copia remota | RF-06, RF-07 |
| `pollJob(jobId, onProgress, signal)` | Polling con `Retry-After`; cancelable | RF-07 |
| `cancelAnalysis(analysisId, jobId)` | Cancela y vuelve a Especificar | RF-07 |
| `reviewItem(analysisId, itemId, action, analyst, value?)` | Confirma, descarta o corrige; actualiza contador | RF-16 |
| `undoLastDecision(analysisId, analyst)` | Deshace la última decisión | RF-16 |
| `loadDefaults()` / `saveDefaults(cfg)` | Configuración global de marcador, umbrales, carpeta y formatos | RF-25 |
| Vistas | Importar, Especificar, Procesando, Resultados, Exportar, Historial, Configuración | Interfaces 3.1.1 |

### M6 · Calidad y pruebas — Felipe

No es código de producción: Felipe escribe las pruebas contra las firmas de este contrato (unitarias por módulo e integración M1↔M2) y la validación del modelo contra RNF-CAL-01 a 03.

## Reparto por integrante

Esteban queda con la carga más alta (M1, la API de M2 y M4); si se nota, exportación puede pasar a Cristóbal.

| Integrante | Módulos | Funciones | Endpoints que toca | RF principales |
| --- | --- | --- | --- | --- |
| Esteban Cancino | M1, M2 (API), M4 | 5 cliente + 2 backend + 5 exportación | Los 5 (implementa y consume) | RF-06, RF-07, RF-21 a RF-24, RF-27 |
| Felipe Medina | M2 (modelo), M6 | 7 de inferencia + pruebas | Ninguno directo | RF-08, RF-09, RF-12 a RF-15 |
| Cristóbal Cariqueo | M3 | 12 | Ninguno | RF-01 a RF-05, RF-17 a RF-20, RF-26 |
| Stephanie Mercado | M5 | 9 + 7 vistas | Ninguno directo (usa M1) | RF-07, RF-10, RF-11, RF-16, RF-25 |

**Orden sugerido**

1. Hasta la Presentación Documentación (16/10): acordar los tipos compartidos y dejar firmas vacías (stubs) de todos los módulos, junto con el C4, el BPMN y el diagrama de dominio.
2. Hacia el Avance 1 (30/10): M1 con un mock de la VPS para que Stephanie avance la UI sin esperar el modelo; M3 con importación y guardado básico; M2 con una primera detección de carriles.
3. Hacia el Avance 2 (20/11): M3 y M5 completos en el flujo principal; M2 con bandas y peso molecular; integración M1↔M2 real.
4. Hacia la Presentación Final (4/12): M4 (exportación), respaldo, pruebas de M6 y ajustes de usabilidad.

## Pendientes

- [ ] Confirmar lenguaje y framework del escritorio para pasar las firmas a tipos reales.
- [ ] Definir si `molecularWeight` usa bp (ADN) o kDa (proteínas); depende de lo que confirme el laboratorio.
- [ ] Decidir si las anotaciones bastan como cajas o requieren máscaras.
- [ ] Validar el reparto con el profesor.
