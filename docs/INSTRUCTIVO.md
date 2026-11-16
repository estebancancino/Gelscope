# Gelscope · Instructivo del sistema

Gelscope analiza imágenes de geles de electroforesis del Laboratorio de Geomicrobiología (UFRO): detecta carriles y bandas, indica si
cada carril tiene bandas, estima el peso molecular cuando hay un marcador, y permite al analista revisar y corregir antes de exportar.

> **Gelscope es una herramienta de apoyo.** Sus resultados automáticos no sustituyen el veredicto del investigador.

**Cómo usar este documento**

| Soy… | Lea |
|---|---|
| Analista de laboratorio | Partes 1 a 3 |
| Administrador técnico | Partes 4 y 5 |
| Equipo de desarrollo | Parte 6 |

Estado del MVP: ver `docs/VERIFICACION_MVP.md` (qué está verificado y qué falta, por ejemplo la validación con geles reales).

---

# Parte 1 · Instalación y puesta en marcha

## 1.1 Cómo funciona

Gelscope tiene dos piezas:

- **App de escritorio** (Windows 10/11 de 64 bits): importa la imagen, guarda el historial y exporta. Todo el historial vive en su computador.
- **API de análisis**: recibe la imagen, ejecuta el motor y devuelve los resultados. La imagen se **elimina del servidor** al terminar,
  cancelar o a más tardar a la hora.

La API puede estar en una VPS (producción) o en el mismo computador (ambiente local).

## 1.2 Ambiente completamente local (todo en un equipo)

Requisitos: Windows 10/11, **Node.js LTS** y **Python 3.11 o superior**.

1. Abra la carpeta del proyecto y ejecute **`local\preparar.cmd`** (solo la primera vez). Crea el entorno de Python, instala dependencias y compila la app.
2. Ejecute **`local\iniciar.cmd`**. Levanta la API en `127.0.0.1:8000` (solo accesible desde su equipo) y abre Gelscope. Al cerrar la app se detiene la API.

Los datos quedan en `local\datos\` (`app\` = historial, imágenes, exportaciones, respaldos y logs; `api\` = cola y temporales). Para empezar de cero,
cierre la app y borre esa carpeta.

> El ambiente local está en la rama `ambiente-local` del repositorio, que **no incluye las correcciones de las auditorías** (está atrasada respecto de `correcciones-auditoria`); haga merge antes de usarla para trabajo real. `preparar.cmd` e `iniciar.cmd` se probaron solo hasta levantar la API;
> la app se probó por separado con las pruebas automáticas.

## 1.3 Instalación con el instalador (usuarios finales)

El instalador se genera con `npm run dist -w apps/desktop` y queda en `apps/desktop/release/Gelscope-Setup-<versión>.exe`.
Ejecútelo, elija la carpeta de instalación y abra «Gelscope» desde el escritorio o el menú Inicio.

> El instalador **aún no se ha ejecutado en un Windows limpio ni en Windows 10**, y no está firmado: Windows puede mostrar una advertencia de «editor desconocido».

## 1.4 Conectar la app con la API

1. Abra la pestaña **Configuración**.
2. En **URL de la API** escriba la dirección (`http://localhost:8000` en el ambiente local, o `https://su-dominio` si hay VPS).
3. Pulse **Guardar y probar conexión**. Debe aparecer «✓ Conectado» con el nombre y versión del modelo.

El botón de la esquina superior derecha muestra el estado del servidor en todo momento («● Servidor conectado» o «✗ Sin conexión»); púlselo para volver a comprobar.

> **Sin conexión** solo impide analizar. El historial, la revisión y la exportación de análisis ya guardados funcionan sin internet.

---

# Parte 2 · Flujo de trabajo del analista

La pantalla tiene una barra superior (**Análisis · Historial · Configuración**) y, durante un análisis, un indicador de cuatro pasos:
**Importar → Especificar → Resultados → Exportar**.

## 2.1 Importar

1. Pulse **Seleccionar imagen…** y elija un archivo **TIFF, PNG o JPEG** (hasta 50 MiB).
2. Gelscope valida el archivo y muestra la vista previa, formato, dimensiones y huella SHA-256.
   Si el archivo está vacío, dañado o no es una imagen compatible, aparece un mensaje específico: elija otro archivo.
3. Complete los datos de la muestra:
   - **Código de muestra** (obligatorio)
   - **Analista** (obligatorio; al escribir se sugieren nombres ya usados, para evitar duplicados)
   - Descripción y Notas (opcionales)
4. Pulse **Continuar a Especificar**. La fecha y hora se registran automáticamente.

Gelscope guarda **su propia copia** de la imagen: mover o borrar el archivo original no afecta al análisis.

## 2.2 Especificar

Aquí se indica al motor qué buscar. Al entrar por primera vez, Gelscope propone los carriles automáticamente.

**Sobre la imagen**
- Las **líneas amarillas verticales** son los separadores de carril: arrástrelas por el tirador para ajustarlas.
- **Agregar separador** crea uno en el carril más ancho; seleccione uno y pulse **Quitar separador** para eliminarlo.
- **Dibujar recorte**: marque un rectángulo; solo se analiza esa región. **Dibujar zona de ruido**: marque una zona (manchas, burbujas) que se ignora.

**Panel derecho**
| Control | Qué hace |
|---|---|
| Número de carriles | Reparte los carriles en partes iguales. |
| **Redetectar carriles** | Pide una nueva propuesta al motor. Puede indicar cuántos carriles espera (opcional). Se aplica sobre lo que ya ajustó; **Volver a la propuesta anterior** deshace. |
| Tipo de cada carril | Marcador de peso, Control, Muestra, Vacío o Excluido. **Lo define el analista**: el sistema propone el carril 1 como marcador, pero la escalera puede estar en otro carril (en las fotos de prueba estaba en el 8.º o el 9.º). Antes de **Analizar**, marque como «Marcador de peso» el carril que tiene la escalera; si no, no habrá pesos moleculares y aparecerá «No hay un marcador de peso válido». |
| Rotación | De -45° a 45°. El motor endereza el recorte para detectar y devuelve las cajas sobre la foto original. Las cajas de las **bandas** son exactas (envolvente); la de cada **carril** es la franja donde la tira inclinada cruza la fila central, y en los extremos puede desviarse unos píxeles. La vista previa no se gira. |
| Umbral de bandas | Cuánto debe destacar una banda para detectarse (más alto = menos bandas). |
| Umbral de cuestionables | Bajo este valor de confianza, una detección queda como «dudosa». |
| Marcador de peso | Nombre, unidad (bp o kDa) y **pesos conocidos de mayor a menor**. Separe con espacio, «;» o «, »; la coma pegada a dígitos es decimal («97,4 66,2 45»). Bajo el campo se muestra cómo se leyeron. «Analizar sin marcador» omite los pesos. |

Los cambios se guardan solos. Cuando todo esté listo pulse **Analizar**.

> El peso molecular solo se calcula si hay un carril de tipo **Marcador de peso** con bandas que sigan la escala indicada. Si no, las bandas
> se muestran sin peso y aparece una advertencia.

## 2.3 Procesando

Muestra el progreso por etapas: preparación, separación de carriles, detección de bandas y estimación del peso molecular. Si hay otros trabajos, verá «En cola».

- **Cancelar análisis** detiene el trabajo en el servidor y vuelve a Especificar.
- **Si se corta la conexión**, su análisis local se conserva. Pulse **Reintentar**: se retoma el mismo trabajo (o se reenvía con el mismo identificador), sin duplicarlo.
- **Si el servidor falló o el trabajo expiró**, aparece **Analizar de nuevo**, que crea un trabajo nuevo.
- **Si sale de esta vista** (por ejemplo, va a Historial) el análisis se **cancela** y no queda nada en el servidor; el análisis vuelve a su estado anterior.

## 2.4 Resultados y revisión

Verá el gel anotado a la izquierda y la tabla de carriles y bandas a la derecha.

**Los estados no dependen solo del color:** cada uno tiene símbolo, texto y estilo de línea.

| Estado | Símbolo | Trazo en la imagen |
|---|---|---|
| Automática | • | continuo |
| **Dudosa** (pendiente de revisión) | ? | discontinuo |
| **Confirmada** | ✓ | grueso |
| **Descartada** | ✗ | punteado y tachado |
| **Corregida** | ✎ | grueso en violeta en pantalla (doble solo en el PNG exportado y en la insignia); se distingue de «Confirmada» por el color y el símbolo |

**Qué hacer con lo dudoso**
- **Confirmar**: acepta la detección.
- **Descartar**: la rechaza (queda en el registro, tachada).
- **Corregir**: en una banda, cambia el peso molecular (déjelo vacío para «sin valor»); en un carril, cambia su tipo. Un carril sin dudas (automático) solo muestra **Corregir tipo**. Cambiar el tipo en Resultados **no recalcula** los pesos moleculares (p. ej. al marcar otro carril como marcador): para eso cambie el tipo en Especificar y vuelva a analizar.
- **Deshacer última decisión**: revierte la decisión más reciente.

Cada decisión guarda **quién y cuándo** la tomó, con un registro de auditoría. El contador «Revisados: X de Y» muestra su avance.
El campo **Analista que revisa** indica a nombre de quién se registran las decisiones.

Avisos que pueden aparecer: imagen saturada, desenfocada o gel incompleto, y «no hay un marcador válido».

### Si cambia la especificación después de analizar
Los resultados pasan a **no vigentes**: aparece un aviso y **no se puede exportar** hasta volver a analizar (Especificar → Analizar).

## 2.5 Exportar

1. Elija los formatos: **PDF**, **CSV**, **PNG anotado**.
2. Pulse **Elegir carpeta…** (se puede dejar una predeterminada en Configuración).
3. Pulse **Exportar**. Al terminar se muestran la carpeta y los nombres de los archivos creados.

| Formato | Contenido |
|---|---|
| PDF | Identificación de la muestra, imagen anotada, resumen, resultados, confianza, revisiones, notas y versión del modelo; distingue lo **automático** de lo **humano**. |
| CSV | UTF-8 (con BOM para Excel), encabezados, una fila por banda. Separador coma y punto decimal; con la casilla **CSV para Excel en español**, punto y coma y coma decimal (márquela si al abrir el archivo en Excel todo queda en una sola columna). |
| PNG | La imagen con carriles, bandas, marcador, controles, zona de ruido y **leyenda**. |

Nunca se sobrescriben archivos: si el nombre existe, se agrega un número. El análisis queda en estado **Exportado**.
Exportar **no requiere conexión**.

## 2.6 Historial

- Busque por **código, analista o descripción**, y filtre por analista, estado y rango de fechas. **Limpiar filtros** restablece la lista.
- **Abrir** reabre el análisis sin duplicarlo (con sus resultados y revisiones).
- **Eliminar** pide confirmación: borra el registro y la copia local de la imagen, pero **no** los archivos ya exportados.

Estados: Borrador · Procesando · Pendiente de revisión · Revisado · Exportado. Un análisis «Obsoleto» tiene resultados que ya no son vigentes.

## 2.7 Configuración y respaldo

- **Valores predeterminados** de los análisis nuevos: marcador, umbrales, carpeta y formatos de exportación.
  Se **copian** a cada análisis al crearlo; cambiarlos no modifica los análisis existentes.
- **El marcador de fábrica es un ejemplo** («NO REAL»): reemplácelo por el marcador real del laboratorio.
- **Crear respaldo…**: copia la base y las imágenes en la carpeta que elija.
- **Restaurar respaldo…**: **reemplaza todo el historial actual** por el del respaldo. Antes guarda una copia del historial actual en la carpeta `respaldos\antes-de-restaurar` de sus datos (puede volver a restaurarla). Informa archivos faltantes o dañados; si algo falla, el historial actual queda intacto.

Haga respaldos periódicos: el historial vive solo en su computador.

---

# Parte 3 · Solución de problemas (analistas)

| Síntoma | Qué hacer |
|---|---|
| «Sin conexión al servidor» | Revise Configuración → URL de la API → **Guardar y probar conexión**. En el ambiente local, ¿abrió Gelscope con `iniciar.cmd`? |
| «No se pudo usar el archivo» | El archivo está vacío, dañado o no es TIFF/PNG/JPEG. Pruebe otro. |
| «La imagen supera el tamaño máximo» | El límite es 50 MiB. |
| Se cortó el análisis | Pulse **Reintentar** (no duplica). Si el servidor se reinició, el trabajo falló: vuelva a analizar. |
| Las bandas no tienen peso | Falta un carril **Marcador de peso** con bandas válidas, o no se indicó marcador. |
| Faltan bandas / sobran bandas | Ajuste el **umbral de bandas**, marque zonas de ruido o corrija los separadores. |
| No puedo exportar | El resultado está obsoleto (cambió la especificación): vuelva a analizar. |
| Error al guardar | Revise espacio en disco; el guardado es transaccional (no quedan datos a medias). |

Los registros de la app están en la carpeta de datos, subcarpeta `logs\` (no contienen imágenes).

---

# Parte 4 · Guía del administrador (VPS)

Resumen; el detalle está en **`deploy/DEPLOY.md`**.

**Requisitos de la VPS:** Linux con systemd, 4 vCPU, 4 GB de RAM, 20 GB de disco, sin GPU, puertos 80/443 y un dominio.

**Piezas** (en `deploy/`): `Caddyfile` (HTTPS automático, TLS ≥ 1.2, límite de 51 MiB), `gelscope-api.service` (un solo worker) y `gelscope.env.example`.
Datos en `/opt/gelscope`: `jobs.db`, `tmp/`, `logs/`.

**Variables de entorno**

| Variable | Predeterminado | Descripción |
|---|---|---|
| `GELSCOPE_HOME` | `var` | Carpeta de datos |
| `MAX_IMAGE_BYTES` | `52428800` | Tamaño máximo de imagen |
| `JOB_TTL_SECONDS` | `3600` | Retención de temporales (máximo 1 hora; la purga corre cada `PURGE_INTERVAL_SECONDS`, así que puede tardar hasta ≈ 5 minutos más) |
| `PURGE_INTERVAL_SECONDS` | `300` | Periodo de la purga |
| `MAX_IMAGE_PIXELS` | `100000000` | Tope de píxeles por imagen (413); evita que un TIFF comprimido agote la RAM |
| `MAX_DECODED_BYTES` | `400000000` | Tope del tamaño decodificado (píxeles × canales × bytes por muestra, 413). Un RGB de 16 bits cuenta el triple que un gris |
| `MAX_PENDING_JOBS` | `50` | Trabajos en cola antes de responder 503 |
| `GELSCOPE_ENGINE` | `auto` | `auto` (U-Net si hay pesos; si no, motor clásico) |
| `MODEL_PATH` | — | Archivo de pesos de la U-Net |
| `MODEL_SHA256` | — | SHA-256 esperado del archivo de pesos; se verifica antes de cargarlo (recomendado) |
| `MODEL_ALLOW_UNSAFE_PICKLE` | — | `1` permite cargar un `.pth` que requiera pickle completo (ejecuta código del archivo). Déjelo sin definir salvo que confíe plenamente en el archivo |

**CLI de administración** (por SSH; solo lectura salvo `purge`; no abre puertos):

```bash
python -m gelscope_admin status                 # cola, trabajo en curso, versión del modelo
python -m gelscope_admin jobs list --state running
python -m gelscope_admin jobs show <jobId>
python -m gelscope_admin logs tail -n 100       # -f para seguir, --job <jobId> para filtrar
python -m gelscope_admin purge --expired        # elimina trabajos vencidos y temporales
python -m gelscope_admin purge <jobId>
```

Con `GELSCOPE_HOME=/opt/gelscope` definido. Para comprobar la política de privacidad: una hora y unos minutos (la purga corre cada 5 min) después del último trabajo, `status` debe mostrar `Carpetas en tmp/ : 0`.

**Operación**
- Al reiniciar la API, los trabajos en cola se retoman y los que estaban en ejecución pasan a `failed` (la app permite reintentar).
- La API **no tiene autenticación**: restrinja el acceso por red (por ejemplo, por IP en el cortafuegos).
- Las imágenes viven solo en `tmp/<jobId>/` y nunca se usan para entrenar.

> Los archivos de `deploy/` **no se han probado en una VPS real**; siga la sección «Verificación» de `DEPLOY.md` tras instalar.

---

# Parte 5 · Modelo de análisis

- **Hoy:** el motor por defecto es **clásico** (`gelscope-classic`): perfiles de intensidad por columnas y filas, detección de picos, ajuste log-lineal del peso contra el marcador.
  No requiere pesos. Se probó con geles **sintéticos** y, con fotos reales, **falla** (en 3 fotos halló 3, 10 y 4 carriles en geles de unos 13): **no lo use con geles reales**. Para trabajar con fotos configure `MODEL_PATH` (U-Net).
  La barra superior de la app muestra «⚠ no apto para fotos reales» mientras el servidor use este motor. Si `MODEL_PATH` está definido y el modelo no carga, la API responde `degraded` en `/v1/health` (con un `warning`) y usa el motor clásico: revise los registros.
- **U-Net (opcional):** arquitectura U-Net con encoder ResNet-18 (1 canal, 2 clases), inferencia por mosaicos de 1024 px con solape de 64 px.
  Se activa con `MODEL_PATH`. **No se incluyen pesos**: los de GelGenie (Hugging Face, usuario `mattaq`) hay que descargarlos. Se probaron con 3 fotos reales (carriles correctos, pero omite alguna banda saturada; ver `VERIFICACION_MVP.md` §8.2).
  Con la U-Net la escalera no siempre queda en el carril 1: si el marcador está en otro carril, cambie su tipo a «marcador» en Especificar o el peso molecular saldrá vacío.
  PyTorch solo CPU: `pip install torch==2.14.1 torchvision==0.29.1 --index-url https://download.pytorch.org/whl/cpu`.
- **Ajuste fino:** se hace **fuera de la VPS**, con imágenes que el laboratorio autorice por escrito; solo se copia el archivo de pesos resultante.
  Debe validarse contra los objetivos del SRS (concordancia ≥ 90 %, error de conteo ≤ 1 banda por carril, error de peso ≤ 15 %).

El motor activo se ve en la pestaña Configuración y en el PDF (versión del modelo).

---

# Parte 6 · Guía para desarrolladores

## 6.1 Estructura

```
apps/desktop/    Electron + TypeScript. src/main (M1 cliente API, M3 persistencia, M4 exportación, IPC, logger),
                 src/preload (contextBridge), src/renderer (React: M5), src/shared (tipos), tests/, e2e/
services/api/    FastAPI. gelscope_api (routers, cola, motor), gelscope_admin (CLI), tests/
deploy/          Caddyfile, systemd, DEPLOY.md
local/           Ambiente local (rama ambiente-local)
docs/            SRS, contrato de funciones, openapi.yaml, esquema SQL, DECISIONES.md, VERIFICACION_MVP.md, este instructivo
```

## 6.2 Comandos

```bash
npm install                       # raíz
npm run lint                      # eslint + ruff
npm run test:api                  # pytest (139 pruebas)
npm test -w apps/desktop          # Vitest (143 pruebas, incluye integración con la API real)
npm run test:e2e -w apps/desktop  # Playwright en Electron real (recompila y restaura better-sqlite3)
npm run dev:api                   # API con recarga en :8000
npm run dev -w apps/desktop       # app en desarrollo
npm run dist -w apps/desktop      # instalador NSIS
```

Si `better-sqlite3` falla con «NODE_MODULE_VERSION»: `npm run rebuild:node -w apps/desktop` (para Vitest) o `npm run rebuild:electron -w apps/desktop` (para la app).
Python: entorno en `services/api/.venv`.

## 6.3 API

Contrato en `docs/openapi.yaml` (vinculante): `GET /v1/health`, `POST /v1/jobs`, `GET /v1/jobs/{id}`, `GET /v1/jobs/{id}/result`, `DELETE /v1/jobs/{id}`.
Errores en `application/problem+json`. `POST` es idempotente por `jobId`. Un trabajo a la vez, en orden de llegada, con cola persistente.
Documentación interactiva de FastAPI en `/docs` (con la API local en marcha).

## 6.4 Convenciones

- Identificadores en inglés con los nombres del contrato; interfaz y documentación en español.
- Coordenadas en píxeles de la imagen original (origen arriba a la izquierda); fechas ISO 8601 con zona horaria; UUID v4.
- Errores con nombre (nunca `null` para indicar fallo).
- Cambios a `openapi.yaml`, al esquema SQL o a las firmas del contrato: **proponer y documentar primero** en `docs/DECISIONES.md`.
- El renderer nunca accede a SQLite, disco ni red: solo la API tipada de `preload`.
- Cada función pública lleva una prueba; cada requisito implementado se anota con su ID (RF/RNF).

## 6.5 Dónde mirar

| Necesito… | Archivo |
|---|---|
| Entender una decisión | `docs/DECISIONES.md` (D-01 a D-74) |
| Qué está verificado y qué no | `docs/VERIFICACION_MVP.md` |
| Instalar en la VPS | `deploy/DEPLOY.md` |
| Cargar pesos de la U-Net | `services/api/README.md` |
| Cambiar la detección | `services/api/gelscope_api/engine/` |
| Cambiar pantallas | `apps/desktop/src/renderer/src/views/` |

---

# Anexo · Glosario

| Término | Significado |
|---|---|
| Carril | Columna del gel donde migra una muestra. |
| Banda | Franja dentro de un carril; indica presencia de un fragmento. |
| Marcador (escalera) | Carril con fragmentos de peso conocido, que sirve de regla. |
| Control | Carril de referencia (positivo o negativo). |
| bp / kDa | Pares de bases (ADN) / kilodaltons (proteínas). |
| Cuestionable / dudosa | Detección con confianza baja o inconsistente que requiere revisión humana. |
| Obsoleto | Resultado que ya no corresponde a la especificación actual. |
| Especificación | Recorte, rotación, carriles, tipos, zona de ruido, umbrales y marcador de un análisis. |
