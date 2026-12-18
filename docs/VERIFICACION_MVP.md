# Gelscope MVP · Lista de verificación (fase 6)

Revisión contra los criterios de finalización del SRS 4.5 y contra los requisitos RF-01 a RF-27 y RNF.
Fecha: 16/10/2026 (actualizado 21/10/2026, tercera auditoría) · Revisión del código: ver `git log` (rama `correcciones-auditoria`; principal `main`).

**Cómo leer la evidencia:** `pytest` = `services/api/tests`; `vitest` = `apps/desktop/tests`; `E2E` = `apps/desktop/e2e/flujo.spec.ts`
(Playwright sobre Electron real y la API real). Estados: ✅ verificado con prueba automática que comprueba valores (no se usa ✅ para revisión visual ni de código) · 🟡 verificado en parte o solo en
este entorno · ❌ no verificado / pendiente.

## 1. Resultado de las pruebas

| Suite | Comando | Resultado |
|---|---|---|
| API (Python) | `npm run test:api` | **143 pruebas, todas pasan** (17/11/2026; 4 de ellas requieren PyTorch y `segmentation-models-pytorch`, si no se omiten) |
| Escritorio (Vitest, incluye la integración M1 ↔ API real) | `npm test -w apps/desktop` | **150 pruebas, todas pasan** (17/11/2026) |
| E2E (Playwright, Electron real + API real) | `npm run test:e2e -w apps/desktop` | **3 pruebas, pasan** (≈ 30 s; ejecutado el 22/10/2026 sobre HEAD tras D-76) |
| E2E sobre la app **empaquetada** | `GELSCOPE_EXE=…\release\win-unpacked\Gelscope.exe npx playwright test` | **3 pruebas, pasan** (el 22/10/2026 pasó con el instalador compilado tras D-76; el compilado tras D-77 **no se pudo ejecutar**: Windows (directiva de Device Guard de este equipo) bloqueó el `Gelscope.exe` sin firmar, así que esa última compilación no tiene E2E empaquetado; antes la evidencia era del 16/10) |
| Linters | `npm run lint` (eslint, tsc aparte, ruff) | sin errores |

Entorno de las pruebas: Windows 11 Home (10.0.26200), Intel Core i7-11800H (16 hilos), 15,8 GB de RAM, Node 24, Python 3.12.

## 2. Criterios de finalización del MVP (SRS 4.5)

| # | Criterio | Estado | Evidencia |
|---|---|---|---|
| 1 | La app se instala y ejecuta en Windows 10 y 11 | 🟡 | Instalador NSIS generado (`npm run dist`, 124,7 MB) y app empaquetada ejecutada en **Windows 11** con el E2E completo. **No se ejecutó el instalador** ni se probó en Windows 10 ni en un Windows limpio. Sin firma de código ni ícono propio (D-50). |
| 2 | Un analista importa una imagen, completa los datos y obtiene una respuesta del motor | 🟡 | E2E «flujo principal»: importar PNG, datos de la muestra, especificar, procesar y ver resultados con la API real (motor clásico). **Solo con un gel sintético:** con 3 fotos reales el motor clásico falla (§8.2). |
| 3 | Se muestran carriles, bandas, presencia/ausencia y peso molecular con marcador válido | 🟡 | E2E (7 bandas, «1000 bp» visible); `pytest` `test_engine.py` (carriles, bandas, presencia, error de peso < 15 % con marcador); sin marcador → pesos nulos y advertencia `no_valid_marker`. Evidencia **solo sintética**; el peso molecular no se evaluó con fotos reales (§8.2). |
| 4 | El analista corrige detecciones cuestionables y queda la trazabilidad | ✅ | E2E: confirmar, deshacer, corregir peso (queda analista y fecha) y descartar; `vitest` `store.test.ts` «revisión (RF-16)» (decisión + `auditoria` + deshacer). |
| 5 | El historial persiste tras reiniciar | ✅ | E2E «el historial persiste tras reiniciar»: cierra y relanza la app con la misma carpeta de datos; la revisión se conserva. |
| 6 | La exportación genera PDF, CSV y PNG coherentes con el análisis vigente | ✅ | E2E (verifica `%PDF-`, BOM y encabezado del CSV, firma PNG); `vitest` `export.test.ts` (texto del PDF extraído con pdfjs, filas del CSV, ancho del PNG); exportar con resultado obsoleto se bloquea. |
| 7 | La VPS elimina las copias temporales según la política | 🟡 | `pytest` `test_api.py`: sin archivos en `tmp/` tras completar+borrar, cancelar, fallar, expirar (410) y reiniciar; purga periódica y de huérfanos; CLI `purge --expired`. **Probado con reloj simulado y en local**, no en una VPS real durante 1 hora. |
| 8 | Las pruebas con stakeholders confirman los umbrales finales de tiempo y exactitud (SRS 4.5, último punto) | ❌ | Requiere al laboratorio (DP-03, DP-04). Fuera del alcance de este trabajo. |
| (adicional) | Un trabajo de 50 MB entrega resultado o error controlado con 4 vCPU | 🟡 | **No es un criterio del SRS 4.5** (el SRS tiene 8 criterios; esta fila se añadió antes). Con el motor clásico ≈ 1 s en esta máquina limitada a 4 hilos; **no se midió con la U-Net en 4 vCPU**, ni en una VPS real, ni con geles reales (ver RNF-REN-01). |

## 3. Mediciones de rendimiento (RNF-REN-01, RNF-REN-02)

Medición con la API real (`uvicorn`, un proceso), motor clásico, tarea `full`, subida + procesamiento + resultado, con el proceso
del servidor limitado a **4 hilos lógicos** (`cpu_affinity`). Imágenes sintéticas (gel con carriles y bandas) en TIFF sin compresión.
Tres repeticiones.

| Caso | Tamaño | Dimensiones | Estado | Tiempo total | RAM pico (muestreada, árbol del proceso) | Carpetas en `tmp/` al terminar |
|---|---|---|---|---|---|---|
| 25 MB | 23,8 MB (8 bits) | 5000 × 5000 | `completed` | 0,92 – 1,07 s | ≈ 427 MB | 0 |
| 50 MB | 46,7 MB (16 bits) | 7000 × 3500 | `completed` | 0,90 – 1,11 s | ≈ 420 MB | 0 |

- **RNF-REN-01** (95 % de los trabajos de hasta 25 MB en ≤ 60 s): 🟡 **solo con el motor clásico** (≈ 1 s, imágenes sintéticas), que no sirve con fotos reales. Con la U-Net, §8.2 midió ≈ 2,5 s para 2 MP con 16 hilos; extrapolando a ≈ 25 MP con 4 hilos saldrían ≈ 100 s o más (**extrapolación, no medición**): riesgo de incumplimiento sin evaluar.
  La prueba exigida (100 trabajos representativos, conexión de 20 Mbps) **no se hizo**; el tiempo real dependerá de la red y de la VPS.
- **RNF-REN-02** (historial < 3 s con 5.000 análisis): ✅ listado paginado + filtro + conteo en **3 ms** sobre 5.000 análisis
  (`vitest` `store.test.ts`, mide en el test; el límite aserto es 3.000 ms). La vista de la app agrega la carga de la interfaz.
- Estas cifras **no incluyen la U-Net** (medida aparte en §8.2 y §8.3) y el hardware es mucho más
  potente que la VPS objetivo; deben repetirse en la VPS con `gelscope-admin` y geles reales antes del piloto.

## 4. Requisitos funcionales

| RF | Estado | Evidencia |
|---|---|---|
| RF-01 Importar imagen | ✅ | `images.test.ts` (TIFF 16 bits, PNG, JPEG); E2E (vista previa y metadatos). |
| RF-02 Validar archivo | ✅ | `images.test.ts`: vacío, formato no admitido, truncado, corrupto, inexistente; mensaje específico en la UI. En el servidor, una imagen con cabecera ilegible o dimensiones que no coinciden da 415 (`test_api.py`, corrección M4). |
| RF-03 Copia local | ✅ | `images.test.ts`: la copia sobrevive a borrar el origen; `store.test.ts`: rechaza imágenes fuera de la carpeta. |
| RF-04 Metadatos | ✅ | `store.test.ts` (código y analista obligatorios, fecha automática); E2E (botón deshabilitado sin datos). |
| RF-05 Sugerir analistas | ✅ | `store.test.ts` (sin duplicados, sin distinguir mayúsculas); UI con `datalist`. |
| RF-06 Enviar a la VPS | ✅ | `api-client.test.ts` + `api-integration.test.ts` (multipart real, idempotencia, 200 en el reintento); `renderer.test.ts`: el envío fallido se reintenta con el **mismo `jobId`** (corrección M2). |
| RF-07 Progreso y cancelación | 🟡 | `pytest` (etapas, cancelación entre etapas); `renderer.test.ts` (cancelar durante la subida, salir de Procesando, error terminal vs. de red; correcciones M1/M3); E2E muestra las 4 etapas. «Cancelar retorna a Especificar» y la salida de la vista Procesando solo están verificadas por pruebas unitarias del orquestador, no en el E2E. |
| RF-08 Detectar carriles | 🟡 | Geles sintéticos: `test_engine.py`, `test_lanes.py`; E2E. **Geles reales:** el motor clásico falla (§8.2); `UNetEngine` + rejilla acierta el número de carriles en las 3 fotos probadas (sin referencia formal). |
| RF-09 Clasificar carriles | 🟡 | Desde D-79 Resultados permite reclasificar cualquier carril (E2E: carril automático → Control, queda «Corregida» con analista); **no recalcula los pesos** (hay que reanalizar desde Especificar). Motor respeta `spec.lanes`; UI permite cambiar el tipo (E2E lee el tipo del carril 1). Solo sintético; con la U-Net la escalera de las fotos reales no estaba en el carril 1 (§8.2). |
| RF-10 Ajustar especificación | 🟡 | E2E: arrastre de separadores, agregar/quitar, umbrales, marcador. Recorte y zona de ruido: `test_engine.py` y control en la UI, **sin prueba E2E del dibujo con el ratón**. |
| RF-11 Redetectar carriles | 🟡 | E2E (reemplaza y ofrece volver). «Esperados» (`laneCount`) lo respetan ambos motores (D-77). Con imágenes de más de 2048 px la especificación se reescala a la copia reducida (`main.test.ts`, corrección A3); **no hay E2E con una imagen grande**. |
| RF-12 Detectar bandas | 🟡 | `test_engine.py`; E2E con geles sintéticos. **Geles reales:** `ClassicEngine` falla; la U-Net segmenta bien pero omite alguna banda saturada con estela (§8.2). |
| RF-13 Presencia/ausencia | 🟡 | `test_engine.py` (`present/absent/empty/excluded`). **Limitación conocida (auditoría M7):** el umbral de bandas es relativo a la banda más fuerte de todo el gel, así que bandas débiles de muestra pueden salir «ausente» sin aviso (con un marcador muy intenso). Pendiente de normalizar por carril o usar un umbral absoluto. |
| RF-14 Peso molecular | 🟡 | `test_engine.py` (error < 15 %, sin marcador → `null` + advertencia). **Solo con geles sintéticos; sin evaluar en fotos reales.** Los pesos del marcador aceptan coma o punto decimal y se muestran como se leyeron (`renderer.test.ts`, corrección M5). |
| RF-15 Cuestionables | 🟡 | `test_engine.py`; E2E (banda tenue → «Dudosa»). Solo sintético. |
| RF-16 Revisar | ✅ | Ver criterio 4. «Deshacer» y el PDF solo consideran decisiones del resultado vigente (`store.test.ts`, corrección M6); «Corregir» rechaza valores no numéricos (M5). |
| RF-17 Resultados obsoletos | ✅ | `store.test.ts`; `export.test.ts` (bloqueo); E2E: cambiar la especificación muestra el aviso, deshabilita «Continuar a Exportar» y «Exportar». |
| RF-18 Guardar localmente | ✅ | `store.test.ts` (transaccional, idempotente); E2E (reinicio). |
| RF-19 Consultar historial | ✅ | `store.test.ts` (filtros, paginación); E2E (búsqueda, estado vacío, limpiar filtros). |
| RF-20 Reabrir análisis | ✅ | E2E (reabre sin duplicar); `store.test.ts`. |
| RF-21 PDF | ✅ | `export.test.ts` (identificación, imagen, resumen, resultados, revisiones, notas, versión del modelo, automático vs humano, sin páginas en blanco, bloque de firma). Plantilla propia D-87 (DP-05 abierto). |
| RF-22 CSV | 🟡 | `export.test.ts` (UTF-8, encabezados, una fila por banda). Separador coma y punto decimal (D-37): **en Excel con configuración regional es-CL se abre en una sola columna** (auditoría M11); hay que importarlo como CSV o cambiar el separador. Pendiente de decisión con el laboratorio. |
| RF-23 PNG anotado | 🟡 | `export.test.ts` (prueba débil: dos buffers difieren y hay más de 20 niveles de gris); revisión visual no reproducible. Máximo 3.000 px de lado y leyenda debajo. Con rotación ≠ 0 las cajas de bandas están en la imagen original (D-74, `test_rotation.py`); la caja del carril es aproximada en los extremos. Sin prueba de la imagen anotada con rotación. |
| RF-24 Destino y estado | ✅ | E2E (carpeta, archivos creados y estado «Exportado»); `export.test.ts`. |
| RF-25 Valores predeterminados | ✅ | `store.test.ts` (se copian, no se referencian). UI de Configuración probada en el E2E solo para la URL de la API. |
| RF-26 Respaldo/restauración | ✅ | `store.test.ts` (instalación nueva, misma instalación, faltantes/dañados, incompatible); antes de restaurar se guarda una copia del historial actual en `respaldos/antes-de-restaurar` y las rutas de imagen manipuladas se rechazan (correcciones A1 y M10). E2E crea el respaldo; la **restauración desde la UI** no está en el E2E. |
| RF-27 Eliminar copia temporal | 🟡 | Ver criterio 7. |

## 5. Requisitos no funcionales

| RNF | Estado | Evidencia / observación |
|---|---|---|
| RNF-REN-01 / 02 | 🟡 / ✅ | Sección 3. REN-01 solo medido con el motor clásico; riesgo con la U-Net en 4 vCPU. |
| RNF-CAL-01 a 03 (calidad del modelo) | ❌ | **No validados**: no hay conjunto de validación del laboratorio. Solo pruebas sintéticas (error de peso < 15 %). El motor clásico es un marcador de posición hasta tener datos reales; la U-Net con pesos de GelGenie se probó a mano con 3 fotos sin referencia (§8.2). |
| RNF-SEG-01 (TLS) | 🟡 | `deploy/Caddyfile` exige TLS ≥ 1.2. **No probado** en una VPS real. El cliente acepta cualquier URL `http://` (por defecto `http://localhost:8000`) sin advertir si el host no es local (pendiente M9). |
| RNF-SEG-02 (sin copias tras el plazo) | 🟡 | Ver criterio 7. Desde D-84 los multipart de más de 1 MiB que Starlette vuelca a disco quedan en `tmp/_uploads/` (dentro de la carpeta administrada, se vacía al arrancar y la purga barre lo de más de 1 h), no en el temporal del sistema; probado por HTTP. Sigue sin cortarse el tamaño durante la lectura del multipart (el `Caddyfile` lo limita a 51 MiB). |
| RNF-SEG-03 (sin entrenamiento) | 🟡 | Las imágenes viven en `tmp/<jobId>/` y, mientras dura la petición, en `tmp/_uploads/` (D-84; la regla del proyecto recoge esa excepción, D-85). No hay código de entrenamiento (revisión de código, no prueba automática). |
| RNF-FIA-01 (guardado transaccional) | ✅ | `store.test.ts`: fallo a mitad de `saveResult` revierte todo; cierre sin `COMMIT` no deja registros parciales. |
| RNF-FIA-02 (restauración 100 %) | ✅ | `store.test.ts`: huellas SHA-256, informe de faltantes, sin referencias rotas. |
| RNF-DIS-01 (sin conexión) | ✅ | `export.test.ts` y E2E: exportar y consultar el historial con el servidor apagado. |
| RNF-DIS-02 (red interrumpida) | ✅ | `api-client.test.ts` (reintento con el mismo `jobId`), `renderer.test.ts` (reanudar sin duplicar). |
| RNF-USA-01 (30 min de capacitación) | ❌ | Requiere prueba de usabilidad con analistas. |
| RNF-USA-02 (no solo color) | 🟡 | Estados con símbolo, texto y estilo de trazo (UI, PNG y leyenda). **No se hizo la revisión visual en escala de grises** exigida por el SRS (solo se comprobó que el PNG tiene distintos niveles de gris). |
| RNF-MAN-01 (módulos y contratos) | 🟡 | Módulos separados y `docs/DECISIONES.md` registra los cambios, pero varios se documentaron **después** (D-70, D-67) y el contrato se actualizó después en `contrato_de_funciones_v0.2.md` (D-84); las funciones M2 (`classifyLanes`, `estimateMolecularWeight`, `flagQuestionable`, `preprocess`) son etapas internas de `Engine.analyze`, no funciones con esos nombres. Ninguna prueba compara `openapi.yaml` con el código. |
| RNF-MAN-02 (logs sin imágenes) | ✅ | `main.test.ts` (logger) y `test_api.py`; formato con fecha, módulo y `jobId`. |
| RNF-POR-01 (Windows 10/11) | 🟡 | Ver criterio 1. |
| RNF-POR-02 (evitar bloqueos para Linux) | 🟡 | La API corre en Windows y es portable; la app se desarrolló en Windows. No se probó en Linux/macOS. |
| RNF-COM-01 (formatos) | ✅ | TIFF/PNG/JPEG de entrada; PDF, CSV UTF-8 y PNG de salida (validados con pdfjs, sharp y lectura directa). |

## 6. Seguridad de la aplicación de escritorio

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; el renderer solo ve la API tipada de `preload` (E2E «seguridad»:
  `require` y `process` no existen, y la API no expone `fs`, `fetch` ni SQL).
- CSP restrictiva (`connect-src 'none'`: el renderer no puede salir a la red) y navegación/ventanas nuevas bloqueadas.
- `getPreviewDataUrl` solo sirve `preview.png`/`thumb.png` dentro de `imagenes/` (`main.test.ts`).

## 7. Pendientes y riesgos conocidos

1. **Datos reales del laboratorio:** validar el motor (RNF-CAL-01 a 03), calibrar umbrales de calidad (D-28) y decidir bp/kDa y el marcador
   real (el marcador de fábrica es un ejemplo, D-05).
2. **U-Net:** los pesos de GelGenie cargan y se probaron con 3 fotos (§8.2); falta medir tiempo/RAM en una VPS de 4 vCPU (ver §8.3) y validar con datos del laboratorio.
3. **VPS:** (la API también corre en Docker, probado en Docker Desktop: D-82, DEPLOY §3.5) probar `deploy/` (Caddy, systemd, TLS), medir 50 MB con 4 vCPU/4 GB y la purga a la hora real.
4. **Windows:** ejecutar el instalador en Windows 10 y 11 limpios; considerar firma de código e ícono propio.
5. **Sin autenticación** (decisión del equipo): restringir el acceso por red hasta definir un mecanismo.
6. **Rotación:** desde D-74 las coordenadas vuelven a la imagen original (probado con gel sintético en ClassicEngine y UNetEngine); la caja del carril es aproximada en los extremos y la vista previa de Especificar no se gira.
7. **E2E del instalador más reciente (pendiente de probar en otro equipo):** el `Gelscope.exe` compilado tras D-77 lo bloqueó la directiva de Device Guard de este equipo (el exe no está firmado, D-50). Quien lo pruebe debe ejecutar `GELSCOPE_EXE=<ruta>\win-unpacked\Gelscope.exe npx playwright test` en `apps/desktop` (3 pruebas) y, aparte, instalar `Gelscope-Setup-0.1.0.exe` en un Windows 10/11 limpio (criterio 1 del SRS).
8. **Decisiones de diseño aún abiertas, sin datos del laboratorio para resolverlas:** el umbral de bandas es relativo a la banda más fuerte de todo el gel (M7); `prepare()` invierte la imagen si su mediana supera 0,5 (heurística no probada con la U-Net); el CSV usa coma y punto decimal (Excel es-CL puede necesitar `;`, M11); el multipart de la API pasa por el temporal del sistema (M8); no hay prueba de aceptación de RNF-CAL ni de usabilidad.
9. **Funciones no implementadas:** gestión de analistas y JSON opcional en Configuración, arrastrar y soltar archivos (D-43).
10. **Brechas de pruebas automáticas:** dibujo de recorte/zona de ruido con el ratón, restauración desde la UI, cancelación desde la
   vista Procesando y la revisión visual en escala de grises.
9. Las decisiones de contrato marcadas «a validar» (D-30, D-40) deben aprobarse en equipo (el contrato se versiona).

## 8. Auditoría independiente (17/10/2026) y correcciones

Un agente auditor revisó el código sin modificarlo (0 críticos, 3 altos, 11 medios). Su veredicto fue «no listo para un piloto con usuarios
reales»; las correcciones de abajo atienden los hallazgos altos y varios medios. **La auditoría no ejecutó el E2E ni validó el motor con geles
reales**; las correcciones se verificaron con las pruebas de este documento (API 74, escritorio 129, E2E 3, reejecutado tras la segunda ronda de correcciones).

| Hallazgo | Estado | Cambio |
|---|---|---|
| A1 Restaurar destruye el historial actual | ✅ corregido | Copia automática previa en `respaldos/antes-de-restaurar`; el diálogo y el informe lo indican. |
| A2 TIFF comprimido agota la RAM | ✅ corregido (2.ª ronda) | La API lee solo la cabecera y rechaza (413) más de `MAX_IMAGE_PIXELS` (100 M) **y más de `MAX_DECODED_BYTES` (400 MB = píxeles × canales × bytes)**; TIFF multipágina lee solo la primera página; una «bomba» PNG da 413. La 2.ª auditoría mostró que contar solo píxeles dejaba pasar un RGB float32 de 2,6 MB que usaba 2,95 GB; con el tope de bytes el peor caso medido es ≈1,2 GB (imágenes sintéticas, motor clásico). |
| A3 Redetectar sin reescalar la spec | ✅ corregido | La spec viaja en coordenadas de la copia reducida. |
| M1 Cancelar/salir de Procesando deja el trabajo vivo | ✅ corregido (2.ª ronda: `cancelAnalysis` es idempotente por `jobId`; antes cancelar durante la subida lo ejecutaba dos veces y dejaba un análisis revisado en «Borrador») | El `jobId` se conoce antes de enviar; salir de la vista o cancelar durante la subida borra el trabajo en el servidor y restaura el estado. |
| M2 Reintento con otro `jobId` | ✅ corregido | El reintento reutiliza el mismo `jobId`. |
| M3 «Reintentar» tras `failed` | ✅ corregido | Un fallo o expiración del servidor ofrece «Analizar de nuevo» (id nuevo); solo los errores de red reanudan. |
| M4 Imagen corrupta da 202 | ✅ corregido | 415 si la cabecera es ilegible o las dimensiones declaradas no coinciden (documentado en DECISIONES.md). |
| M5 Pesos con coma decimal / «Corregir» | ✅ corregido (2.ª ronda) | Coma o punto decimal, vista de lo leído, validación y pesos de mayor a menor. Lo ambiguo o inválido («10000,5000,3000», «1.500», «1e3», «0») **se informa y bloquea Analizar** en vez de descartarse en silencio. |
| M6 Deshacer con resultados antiguos | ✅ corregido | Solo se consideran decisiones del resultado vigente. |
| M10 Rutas con `..` en la base | ✅ corregido (2.ª ronda) | `toAbsolute` exige la forma `imagenes/<carpeta>/<archivo>` (la 2.ª auditoría mostró que `imagenes/x.tif` borraba toda la carpeta); «Eliminar» valida antes de borrar; la restauración rechaza rutas manipuladas y exige que el manifiesto apunte a `gelscope.db`. |
| UUID sin normalizar / 404 en ids mal formados | ✅ corregido (2.ª ronda) | `jobId` canónico en todas las rutas; GET/DELETE con id mal formado dan 404. La primera versión usaba el id crudo en `DELETE` y `result` (500 y 410 falso): corregido y probado. |
| M7 Umbral relativo al gel | ❌ pendiente | Ver RF-13. |
| M8 Imagen pasa por el temporal del SO | ❌ pendiente | Ver RNF-SEG-02. |
| M9 Sin validar 50 MiB al importar; `http://` remoto | ❌ pendiente | La app sube igual y recién ahí recibe el 413; no advierte de HTTP no local. |
| M11 CSV en Excel es-CL | ❌ pendiente | Ver RF-22. |
| Hallazgos bajos (spec sin validación semántica, un solo carril, accesibilidad del diálogo y de los separadores, instancia única, dependencias de Python sin fijar, vista previa de 16 bits, etc.) | ❌ pendiente | Ver el informe de auditoría. |

### 8.1 Segunda auditoría (17/10/2026)

Una segunda auditoría concluyó que la primera ronda de correcciones **no era suficiente** (A2 explotable con RGB/float, regresión en `DELETE`/`result`
con ids no canónicos, carrera al cancelar durante la subida, ruta `imagenes/<archivo>` sin cerrar, pesos ambiguos). Esos puntos se corrigieron
(ver las filas «2.ª ronda» de arriba) y **se reejecutaron las pruebas y el E2E** (74 / 129 / 3). Además: `exportAll` valida los formatos; un error
permanente del servidor (413, 415, 422, conflicto) ya no ofrece «Reintentar»; una bomba PNG da 413 en vez de 415.

Quedan **pendientes** de esta ronda:
- No hay conciliación al iniciar la app: **cerrar la ventana durante «Procesando»** deja el análisis en «Procesando» y el trabajo vivo en el servidor hasta una hora.
- ~~Las copias `antes-de-restaurar` se acumulan~~ (poda a las 3 más recientes, D-80); sigue sin comprobarse el espacio libre y el rollback a mitad del intercambio de restauración no tiene prueba que inyecte un fallo.
- El componente `Procesando` no tiene prueba de componente (la lógica está probada en el orquestador, no en la vista).
- ~~IPC como defensa en profundidad~~: resuelto en D-80 (rutas concedidas por selector, permisos denegados, solo el marco principal). Sigue sin validarse cada argumento con un esquema.
- `/v1/health` no informa `maxImagePixels` ni `maxDecodedBytes`; el cliente acepta hasta 400 M px al importar y recién falla al subir (relacionado con M9).
- Dos POST simultáneos con el mismo `jobId` pueden pisarse el temporal (no reproducido).
- Memoria de la U-Net: medida en §8.3 (una sola imagen de 100 MP, 16 hilos); falta la medición en una VPS de 4 vCPU.

## 8.2 Prueba con geles reales (18–21/10/2026)

Se probaron **3 fotografías reales** de geles del laboratorio (JPEG de 2000×1123, fondo rojo; escalera y muestras; no se guardaron en el
repositorio). **No hay anotaciones de referencia**: «a ojo» significa que se contó visualmente sobre las superposiciones. Resultados:

| Motor | 1.jpg (≈13 carriles) | 2.jpg (escalera + ≈11 muestras, estelas) | 3.jpg (≈13 carriles, gel inclinado) |
|---|---|---|---|
| `ClassicEngine` | 3 carriles, 3 bandas (**falla**) | 10 carriles, 1 banda por carril | 4 carriles (**falla**) |
| `UNetEngine` con GelGenie Universal-Dic-2023 y agrupación por columnas (1.ª versión) | 5 carriles, 12 bandas | 14 carriles, 33 bandas | 9 carriles, 36 bandas |
| `UNetEngine` + rejilla de carriles (`engine/lanes.py`) | **13 carriles**, escalera en el 9.º (7 bandas) | **13 carriles**, 19 bandas | **13 carriles**, escalera en el 8.º (6 bandas), 29 bandas |

- Pesos: `mattaq/GelGenie-Universal-Dec-2023` (Hugging Face, Apache-2.0), checkpoint `checkpoints/checkpoint_epoch_579.pth` (172 MB). Arquitectura
  verificada: `smp.Unet("resnet18", in_channels=1, classes=2)`; los pesos cargan con `strict=True` (0 claves faltantes). El checkpoint guarda la red en la
  clave `network` (corregido en `extract_state_dict`). Polaridad: la imagen tal cual (bandas más claras que el fondo); invertida no detecta nada.
- Tiempo y memoria (CPU, 16 hilos, imagen completa de 2 MP): ≈2,5 s por imagen y ≈0,6 GB de RAM. **No medido** con 4 vCPU ni con imágenes de 25–50 MP.
- La U-Net segmenta bien las bandas y la escalera, pero **omite bandas que existen**: la banda de la muestra del carril 8 de `1.jpg` y la banda superior del carril 7 de
  `3.jpg` (probabilidad ≈ 0), ambas saturadas con una estela. También marca las ranuras de los pocillos (en `2.jpg`, se descartan por alineación) y el frente de
  colorante/dímeros del fondo (que son señal real, no «errores» del modelo).
- La rejilla de carriles acierta el **número** de carriles y qué carril es la escalera en los 3 geles; los bordes de los carriles no se midieron contra una referencia.
- **Los pocillos casi no ayudan en estas fotos:** en los JPEG las ranuras tienen un contraste de ~1 % y no se pudo fijar la fase con ellas (la fase sale de las
  bandas). El código de pocillos solo afina la fase cuando coincide con la de las bandas (probado con geles sintéticos).
- **Peso molecular:** no se evaluó (se desconoce el marcador real y sus pesos). La escalera de `1.jpg` salió con 7 bandas y la de `3.jpg` con 6 (se ven ≈9 y ≈10):
  las bandas superiores, muy juntas, se funden en una sola caja.
- **Conclusión:** con 3 imágenes no se puede afirmar exactitud (RNF-CAL-01 a 03 siguen **sin validar**). El motor U-Net con la rejilla es utilizable como
  punto de partida con revisión humana; el motor clásico no lo es con fotos reales.

## 8.3 Tercera auditoría (21/10/2026)

Auditoría independiente de todo el proyecto (lint, typecheck y pruebas limpios; sin E2E). Corregido en esta ronda (D-67 a D-70):
- **N-1 (alto):** `torch.load` con `weights_only=True` por defecto; pickle completo solo con `MODEL_ALLOW_UNSAFE_PICKLE=1`; `MODEL_SHA256` opcional. Prueba con un pickle que ejecuta código (`test_hardening.py`). Comprobado con un checkpoint de la misma estructura que el de GelGenie (red + Adam + CosineAnnealingLR) generado en la prueba; **no se volvió a cargar el `.pth` real** de GelGenie con `weights_only=True` en la API, solo en la medición de memoria de abajo.
- **N-2:** modelo configurado que no carga → `/v1/health` `degraded` + `warning`.
- **N-3:** el paso de la rejilla funciona con 2 a 4 carriles que ocupan la imagen (3 casos paramétricos que fallaban antes de la corrección).
- **N-12:** separadores duplicados no crean carriles de ancho 0 en `UNetEngine`.
- **N-6/N-7:** estados de los criterios 2 y 3 y de RF-09, RF-10, RF-14 y RF-15 bajados a 🟡; cifras de pruebas, rama y estado de PyTorch corregidos; INSTRUCTIVO avisa que el motor clásico no sirve con fotos reales.
- **N-4 (memoria, medido con torch real y los pesos de GelGenie):** imagen gris de 8 bits de 10000×10000 (100 MP, el tope): **pico de RSS 2,47 GB** (0,59 GB base) y 112 s con 16 hilos. Cabe bajo `MemoryMax=3G` con ≈0,5 GB de margen, **pero** es un solo caso (gris 8 bits); otros formatos dentro de `MAX_DECODED_BYTES` no se midieron, y con 4 vCPU el tiempo será bastante mayor. Si en la VPS se supera `MemoryMax`, baje `MAX_IMAGE_PIXELS` (p. ej. a 50 M).

**Revisión de esas correcciones (22/10/2026, D-71):** una segunda revisión independiente del commit d63159a no halló regresiones (el `.pth` real de GelGenie carga con `weights_only=True`; las 3 fotos siguen en 13 carriles). Corrigió: tope del paso con carriles alternos, `warning` acotado, mensaje de archivo corrupto, normalización de `MODEL_SHA256`, insignia «degradado» en la app, documentación de `deploy/` y pruebas que no requieren torch. Pruebas: API 104, escritorio 130; E2E no ejecutado.

**Cerrado después (D-75 a D-81):** rutas del IPC concedidas por selector, permisos y marco del renderer, poda de copias previas, resultado obsoleto si la spec cambia durante el análisis, dependencias de Python fijadas, reclasificación de carriles automáticos en Resultados (RF-09), leyenda «herramienta de apoyo» en Resultados (SRS 3.4), aviso de `http://` remoto en Configuración, `laneCount` en la U-Net, normalización de intensidad por profundidad real, N-8 (errores del framework en problem+json), N-11 (imagen de 1 px), `jobId` UUID v4, fecha ISO en los registros, N-5 (estados HTTP en el cliente), N-9 y subidas con el mismo `jobId`, N-10 (cierre con hilo vivo), conciliación al arrancar la app, validación de `saveResult`, instancia única de la app. 

**Siguen abiertos** (auditoría 3): N-14 (inversión por mediana en `prepare`), N-15 a N-17, huecos de pruebas (N-18) y los pendientes de §8.1.

## 8.4 App instalada contra la API en Docker (23/10/2026)

El usuario instaló `Gelscope-Setup-0.1.0.exe` (compilado el 22/10 a las 16:36, **anterior a D-78..D-80**) en `%LOCALAPPDATA%\Programs\Gelscope`. Se probó esa app instalada (datos en una carpeta temporal, sin tocar los del usuario) contra el contenedor Docker con la U-Net (D-82):

- **E2E contra el `.exe` instalado:** la prueba de seguridad del renderer pasó; el flujo principal avanzó por importar → especificar → procesar → resultados → revisar/corregir bandas y falló solo en el paso «Corregir tipo» de un carril automático, que no existía en esa compilación (D-79); la tercera prueba falló en cascada. No es un defecto de la app: el instalador era anterior a ese cambio.
- **Foto real `1.jpg` con la U-Net en Docker, sin configurar nada** (la URL por defecto `http://localhost:8000`): la barra mostró «Servidor conectado · gelscope-unet»; importó la foto (JPEG 2000×1123); propuso **13 carriles**; analizó (13 carriles, 11 bandas); exportó PDF (≈ 0,9 MB), CSV y PNG; el historial conservó el análisis.
- **Hallazgos de esa prueba:**
  1. **El carril 1 queda como «Marcador de peso» aunque la escalera está en el 9.º**: no hay peso molecular y aparece «No hay un marcador de peso válido». Hay que cambiar el tipo del carril en Especificar. **Decisión del equipo (D-83): lo define el analista**; no se propone automáticamente.
  2. Con 13 carriles las etiquetas «Muestra N» del recuadro se superponen en la parte superior de la imagen.
  3. La leyenda de Resultados dice «Corregida (trazo doble)» pero en pantalla se dibuja con trazo grueso violeta.
- **Segunda ronda, tras reinstalar (instalador del 23/10 14:42, HEAD tras D-83):** el **E2E completo contra el `.exe` instalado pasó 3/3** (incluye «Corregir tipo», D-79). Las 3 fotos reales contra Docker con la U-Net, sin configurar nada: 13 carriles en cada una y 11, 19 y 29 bandas (igual que sin Docker); exportaron PDF, CSV y PNG y el historial conservó el análisis. Resultados muestran la leyenda de herramienta de apoyo y el botón «Corregir tipo» en carriles automáticos.
- No se probó con marcador real, otras fotos, ni Windows 10/11 limpios. Con esto el criterio 1 del SRS (instalación) queda verificado en **un** equipo con Windows 11, no en uno limpio.

## 8.5 Auditorías 5 y 6, y tercera ronda con la app instalada (24–25/10/2026)

- **Auditoría 5 (D-84):** multipart dentro de `tmp/_uploads/`; 503 con `Retry-After: 1` en subidas simultáneas con el mismo `jobId` (antes 500); validación completa del resultado remoto en el cliente; contrato de funciones v0.2.
- **Auditoría 6 (D-85):** la restauración aborta si falla la copia de imágenes; la exportación reserva el destino y usa un temporal único; la API no cierra la base si el hilo del motor sigue vivo; cancelar durante la descarga del resultado ya no lo guarda (RF-07).
- **Verificación del 25/10:** 143 pruebas de Python y 148 de escritorio, ruff, eslint y tsc. Contenedor Docker reconstruido (`/v1/health` ok, `gelscope-unet`). Instalador regenerado (00:54) e instalado por el usuario: **E2E contra el `.exe` instalado 3/3**. Las 3 fotos reales contra Docker, de punta a punta (importar, proponer carriles, analizar, exportar PDF/CSV/PNG, historial): `1.jpg` 13 carriles y 11 bandas; `2.jpg` 13 y 19 (11 pendientes de revisión); `3.jpg` 13 y 29. Son conteos del programa, **sin referencia del laboratorio**.
- **Mejoras posteriores (D-86, sin instalador nuevo):** CSV opcional para Excel en español (`;` y coma decimal); en Resultados la etiqueta del carril se abrevia al número cuando no cabe (hallazgo 2 de §8.4) y la banda corregida se dibuja con trazo doble, como dice la leyenda (hallazgo 3); la API registra cuando descarta la fila de pocillos. 150 pruebas de escritorio y E2E de desarrollo 3/3; el E2E no comprueba el aspecto de las etiquetas ni la casilla del CSV, y **no** se revisó en pantalla con fotos reales.

- **Cuarta ronda (15/11/2026, instalador de las 23:30 con D-86):** E2E contra el `.exe` instalado 3/3. Cuatro fotos reales contra Docker de punta a punta (las tres anteriores y una nueva con estelas intensas): 13 carriles en todas; bandas 12, 11, 19 y 29. Visto en capturas: con 13 carriles las etiquetas ya no se pisan (los carriles angostos muestran solo el número), la banda corregida se dibuja con doble trazo y el CSV «para Excel en español» sale con `;` y coma decimal. No se abrió el CSV en Excel. En la foto nueva (estelas) las detecciones se ven pobres a simple vista: marca tramos de estela como bandas y solo 2 bandas en la escalera; sin referencia del laboratorio no se cuantificó.

## 9. Cómo reproducir esta verificación

```bash
npm install
npm run lint
npm run test:api                          # 104 pruebas de la API
npm test -w apps/desktop                  # 136 pruebas (la de integración usa services/api/.venv)
npm run test:e2e -w apps/desktop          # E2E en Electron (recompila better-sqlite3 y lo restaura)
npm run dist -w apps/desktop              # instalador en apps/desktop/release/
```
