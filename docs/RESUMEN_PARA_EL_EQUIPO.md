# Gelscope · Resumen del trabajo y por qué se decidió así

Para el equipo (y para Claude u otro asistente que trabaje en el repo). Estado al 17/11/2026, rama `correcciones-auditoria`.
El detalle de cada decisión está en [`DECISIONES.md`](DECISIONES.md) (D-01 a D-86); la evidencia de qué está probado, en [`VERIFICACION_MVP.md`](VERIFICACION_MVP.md).

## 1. En una frase

El MVP funciona de punta a punta: importar la foto del gel, especificar carriles, analizar con la U-Net de GelGenie, revisar y corregir, exportar PDF/CSV/PNG y guardar el historial. **Lo que falta no es código sino datos del laboratorio**: sin su marcador real los pesos moleculares no significan nada, y sin imágenes interpretadas por sus analistas no se puede afirmar exactitud.

## 2. Cómo está construido

```
App de escritorio (Electron, Windows)            VPS o Docker
┌───────────────────────────────────┐            ┌──────────────────────────────┐
│ Renderer (React, M5)              │            │ API FastAPI  /v1/*           │
│   solo usa la API tipada (preload)│            │   cola SQLite, 1 trabajo a   │
│ Proceso principal                 │  HTTPS     │   la vez                     │
│   M1 cliente API ─────────────────┼──────────► │   motor UNetEngine (GelGenie)│
│   M3 SQLite local + imágenes      │            │   o ClassicEngine            │
│   M4 exportación PDF/CSV/PNG      │            │   tmp/<jobId>/ se borra ≤1 h │
└───────────────────────────────────┘            └──────────────────────────────┘
```

| Pieza | Dónde | Por qué así |
|---|---|---|
| App de escritorio Electron + React | `apps/desktop` | El historial y las imágenes quedan en el equipo del analista; el servidor solo procesa. |
| El renderer no toca disco, red ni SQLite | `src/preload`, `src/main/handlers.ts` | Seguridad de Electron (`contextIsolation`, sin `nodeIntegration`). Además, el renderer solo puede usar rutas que la persona eligió en un selector nativo (D-80). |
| API FastAPI con cola en SQLite, un trabajo a la vez | `services/api` | Una VPS pequeña sin GPU: procesar en paralelo agotaría la memoria. La cola sobrevive a reinicios. |
| Motor `UNetEngine` con pesos de GelGenie | `engine/unet.py`, `engine/lanes.py` | El motor clásico por perfiles no sirvió con fotos reales (§8.2 de VERIFICACION). GelGenie segmenta bandas bien; los carriles se infieren con una rejilla regular (D-64). |
| `ClassicEngine` | `engine/classic.py` | Motor de desarrollo y de pruebas (rápido, sin PyTorch). La app avisa «no apto para fotos reales» si está activo (D-73). |
| Docker | `deploy/docker-compose.yml`, `services/api/Dockerfile` | Levantar la API con la U-Net en cualquier equipo sin instalar Python ni PyTorch a mano (D-82). |

## 3. Cómo se trabajó

- **Contrato primero.** `docs/openapi.yaml`, `docs/gelscope_schema.sql` y el contrato de funciones son la fuente de verdad. Cualquier cambio se propone y se anota en `DECISIONES.md` antes de aplicarlo; nunca en silencio. Así cada integrante puede programar contra una firma sin esperar al otro.
- **Por fases (0 a 6)**, cada una con pruebas en verde y un commit: estructura → API → motor → proceso principal de Electron → interfaz y E2E → CLI, deploy y empaquetado → verificación.
- **Seis rondas de auditoría independiente** (en una de ellas, tres agentes revisaron por separado arquitectura, requisitos y código). Cada hallazgo se corrigió con una prueba que lo reproduce y quedó en DECISIONES (D-51 en adelante).
- **Verificación honesta.** En VERIFICACION un ✅ solo significa «hay una prueba automática que comprueba valores». Lo visto a mano o probado solo en un equipo es 🟡. Se prefirió rebajar estados antes que sobredeclarar.

## 4. Decisiones clave y su porqué

### Producto
| Decisión | Por qué | Ref. |
|---|---|---|
| **El analista define qué carril es el marcador.** El motor propone el carril 1 y la persona lo corrige en Especificar o en Resultados. | Adivinar «el carril con más bandas» confunde la escalera con muestras con estelas. Equivocarse en silencio es peor que pedir un clic. | D-83, D-79 |
| **El marcador de fábrica es un ejemplo marcado «NO REAL».** | No conocemos el marcador del laboratorio; un valor creíble pero falso daría pesos falsos con apariencia de válidos. | D-05 |
| **bp o kDa lo trae el marcador**; el motor no asume unidad. | El laboratorio no ha confirmado si trabaja con ADN o proteínas. | D-04 |
| **Bandas dudosas para revisar**, con confirmar, descartar, corregir y deshacer; todo queda con analista y fecha. | Es una herramienta de apoyo: el veredicto es del investigador (la leyenda lo dice en pantalla). | D-33, D-57, D-78 |
| **Sin autenticación.** | Decisión del equipo para el MVP. Por eso el acceso al servidor debe restringirse por red (IP/VPN), y el `jobId` es un UUID v4 aleatorio: es la única barrera para leer un resultado ajeno. | D-02, D-49, D-76 |
| **No se implementaron** gestión de analistas, JSON opcional ni arrastrar y soltar. | Fuera del alcance mínimo; los nombres se sugieren desde el historial. | D-43 |

### Privacidad de las imágenes
| Decisión | Por qué | Ref. |
|---|---|---|
| La imagen vive en el servidor solo durante el trabajo (`tmp/<jobId>/`) y se borra al terminar, cancelar o a la hora. Los multipart grandes pasan por `tmp/_uploads/` mientras dura la petición. | Requisito del SRS (RF-27, RNF-SEG-02). Antes los multipart grandes caían en el temporal del sistema y quedaban fuera de la purga. | D-17, D-84 |
| Los registros no llevan imágenes ni rutas internas. | RNF-MAN-02; los errores de PIL traían la ruta de `tmp/`. | D-73 |
| Las imágenes **nunca** se usan para entrenar. | Requisito del SRS; cualquier ajuste del modelo necesita autorización escrita del laboratorio. | RNF-SEG-03 |

### Motor
| Decisión | Por qué | Ref. |
|---|---|---|
| U-Net solo para bandas; carriles por rejilla regular que incluye carriles vacíos. | GelGenie no detecta carriles. La rejilla con paso estimado funcionó en las fotos reales (13 carriles en las 4). | D-64, D-66, D-69, D-71 |
| La fila de pocillos se descarta solo si está pegada al borde superior del gel. | Antes se borraban bandas reales alineadas (mismo amplicón en todos los carriles). | D-72 |
| Con rotación, todas las coordenadas vuelven a la imagen original. | Las anotaciones y el PDF se dibujan sobre la original; antes quedaban desplazadas. | D-74 |
| Intensidad normalizada por la profundidad real (8 a 16 bits). | Un TIFF de 12 bits guardado en 16 quedaba casi negro. | D-77 |
| Pesos cargados con `torch.load(weights_only=True)` y SHA-256 opcional. | Un `.pth` es un pickle: cargarlo completo ejecuta código con los permisos del servicio. | D-68 |
| Topes de píxeles y de bytes decodificados (413). | Una imagen enorme o una «bomba de descompresión» tumbaría la VPS. | D-51, D-58 |

### Datos locales y exportación
| Decisión | Por qué | Ref. |
|---|---|---|
| Rutas relativas en SQLite y respaldo con manifiesto SHA-256. | Restaurar en otro equipo sin referencias rotas; detectar archivos dañados. | D-34, D-35 |
| Restaurar guarda antes una copia del historial actual y aborta ante cualquier error de copia. | Un fallo a mitad no debe dejar al laboratorio sin historial. | D-54, D-85 |
| Si cambia la especificación, el resultado queda «no vigente» y no se puede exportar. | Evita informes que no corresponden a la especificación actual (RF-17). | D-32, D-80 |
| CSV con coma por defecto y casilla «CSV para Excel en español» (`;` y coma decimal). | Excel configurado en español abre mal el CSV estándar; falta que el laboratorio confirme su configuración. | D-37, D-86 |
| Se neutralizan fórmulas en el CSV (`=`, `+`, `-`, `@`). | Un código de muestra malicioso podría ejecutarse en Excel. | D-37 |

### Robustez (lo que encontraron las auditorías)
Cancelar en cualquier momento (subida, cola, descarga) no deja trabajos remotos ni guarda resultados (D-55, D-61, RF-07). Reintentar con el mismo `jobId` es idempotente (D-53). La API no cierra la base mientras el motor sigue escribiendo (D-75, D-85). Al abrir la app se concilian análisis que quedaron «procesando» (D-75). Exportaciones simultáneas no se pisan (D-85). El cliente valida el resultado completo contra el OpenAPI antes de guardarlo (D-84).

## 5. Estado actual

**Verificado (17/11/2026):** 143 pruebas de la API, 150 de escritorio, lint y tipos sin errores, E2E 3/3 en desarrollo y contra la app instalada. Cuatro fotos reales procesadas de punta a punta contra la API en Docker con la U-Net (13 carriles en todas).

**No verificado:**
- Exactitud (criterios del SRS: ≥ 90 % de coincidencia, ≤ 1 banda de error, ≤ 15 % en peso). Necesita el conjunto de validación del laboratorio.
- Instalación en un Windows 10/11 limpio. El instalador **no está firmado**; SmartScreen o Device Guard pueden bloquearlo.
- Despliegue real en VPS con Caddy y HTTPS; rendimiento con TIFF de 16 bits de 25–50 MB en 4 vCPU.

**Limitaciones conocidas de la U-Net:** omite bandas saturadas con estela, funde bandas muy juntas de la escalera y marca tramos de estela como bandas en geles muy sucios.

## 6. Qué sigue

1. **Enviar al laboratorio [`SOLICITUD_LABORATORIO.md`](SOLICITUD_LABORATORIO.md)** (marcador, imágenes interpretadas con [`plantilla_validacion.csv`](plantilla_validacion.csv), umbrales, datos del piloto). Es lo único que desbloquea la validación.
2. Con esos datos: medir exactitud, calibrar umbrales y decidir si conviene un umbral de banda relativo a cada carril.
3. Probar el instalador en un equipo limpio y el despliegue en la VPS.
4. Integrar `correcciones-auditoria` en `main` (hoy `main` solo tiene el commit inicial).

## 7. Para quien trabaje con Claude en este repo

- **Claude lee `CLAUDE.md` (y `AGENTS.md`, que es igual) al empezar.** Ahí están las convenciones y los comandos. Pídele que lea también este archivo y `DECISIONES.md` antes de cambiar algo del motor, del contrato o de la exportación.
- **Pídele que proponga y anote en `DECISIONES.md`** cualquier cambio a `openapi.yaml`, al esquema SQL o a una firma. Es la regla que más evitó contradicciones entre partes.
- **Pídele que agregue la prueba primero** cuando corrija un error, y que corra `npm test`, `python -m pytest` y `npm run test:e2e` antes de dar algo por terminado.
- **Pídele estados honestos en VERIFICACION**: si no hay prueba automática, no es ✅.
- Trampas conocidas del entorno:
  - `better-sqlite3` necesita compilarse distinto para Vitest y para Electron (`npm run rebuild:node` / `rebuild:electron`); `npm run test:e2e` lo hace solo.
  - PyTorch debe instalarse desde el índice **CPU** junto con `torchvision==0.29.1`; con el torchvision de PyPI la U-Net no carga y la API queda `degraded`.
  - Los pesos de GelGenie (`universal_dec2023_checkpoint.pth`, 172 MB) **no están en el repo**; se piden aparte y su ruta va en `deploy/.env` (no versionado).
  - Las fotos del laboratorio van en `fotos-prueba/` (ignorada por git). No las subas al repo.
- Para levantar todo en local: ver [`INSTRUCTIVO.md`](INSTRUCTIVO.md) §1.2–1.4 y `deploy/DEPLOY.md` §3.5.
