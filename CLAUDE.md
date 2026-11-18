# Gelscope — convenciones del proyecto

MVP de análisis de geles de electroforesis (Laboratorio de Geomicrobiología, UFRO).
Fuentes de verdad en `docs/` (SRS, contrato de funciones, `openapi.yaml`, `gelscope_schema.sql`). Decisiones en `docs/DECISIONES.md`. Resumen del trabajo y del porqué de las decisiones: `docs/RESUMEN_PARA_EL_EQUIPO.md` (léelo al empezar).

## Estructura
- `apps/desktop`: Electron + TypeScript; UI React + Vite. Main: M1, M3, M4, IPC, logger. Renderer: M5.
- `services/api`: FastAPI, cola en SQLite, motor `ClassicEngine`/`UNetEngine`, CLI `gelscope_admin`.
- `deploy/`: Caddyfile, systemd, DEPLOY.md.

## Convenciones
- Identificadores de código en inglés con los nombres del contrato (`submitJob`, `saveResult`, `detectLanes`…). Interfaz, errores al usuario y documentación en español.
- Coordenadas en píxeles de la imagen original, origen arriba a la izquierda. Fechas ISO 8601 con zona horaria. IDs UUID v4.
- Nunca devolver `null` para indicar un fallo: lanzar errores con nombre.
- Sin autenticación. Rutas de la API con prefijo `/v1`. `saveResult` lo llama M5.
- Cambios a `openapi.yaml`, al esquema SQL o a firmas del contrato: proponer y documentar primero (en `docs/DECISIONES.md`); nunca en silencio.
- Cada función pública lleva una prueba. Cada requisito implementado se anota con su ID (RF-xx/RNF-xx) en comentario o docstring.
- El renderer nunca accede a SQLite, disco ni red: solo la API tipada de `preload` (`contextIsolation: true`, `nodeIntegration: false`).
- Logs sin imágenes ni su contenido (RNF-MAN-02). Imágenes nunca fuera de `tmp/` en la VPS: en `tmp/<jobId>/`, salvo los multipart grandes en curso, que Starlette vuelca en `tmp/_uploads/` hasta que termina la petición (D-84); nunca usadas para entrenamiento.
- Fuera de alcance: autenticación, E1, E2, E4, E5, entrenamiento, panel web.

## Comandos
- `npm install` (raíz), `npm run lint`, `npm test`, `npm run dev:api`, `npm run dev:desktop`.
- Python: entorno en `services/api/.venv` (Python 3.12); `python -m ruff check .`, `python -m pytest`.

- Escritorio (`apps/desktop`): `npm run dev` (Electron + Vite), `npm run build`, `npm test` (Vitest, módulo nativo para Node), `npm run test:e2e` (Playwright; recompila `better-sqlite3` para Electron y lo restaura). Requiere `services/api/.venv` para la prueba E2E y la de integración.
- Empaquetar: `npm run dist` (instalador NSIS en `apps/desktop/release/`); probar lo empaquetado: `GELSCOPE_EXE=<ruta a Gelscope.exe> npx playwright test`.
- Administración de la VPS: `python -m gelscope_admin status|jobs|logs|purge` (ver `deploy/DEPLOY.md`).
- Si `better-sqlite3` falla con «NODE_MODULE_VERSION», ejecute `npm run rebuild:node` (Vitest) o `npm run rebuild:electron` (app).

## Flujo de trabajo
Por fases (0–6): al terminar cada una, pruebas en verde, commit claro y resumen breve.
