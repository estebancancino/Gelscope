# Gelscope · ambiente completamente local

Todo corre en este equipo: la API de análisis (`127.0.0.1:8000`, solo accesible desde aquí) y la app de escritorio.
No se necesita VPS, dominio ni internet (salvo para instalar dependencias la primera vez).

## Requisitos
Windows 10/11 de 64 bits, **Node.js LTS** y **Python 3.11+**.

## Uso
1. `local\preparar.cmd` (una sola vez): crea el entorno de Python, instala dependencias y compila la app.
2. `local\iniciar.cmd`: levanta la API local y abre Gelscope. Al cerrar la app se detiene la API.

La URL de la API ya viene configurada como `http://localhost:8000` (Configuración → «Guardar y probar conexión» confirma la conexión).

## Dónde quedan los datos
`local\datos\` (no se versiona): `app\` (historial, imágenes, exportaciones, respaldos, logs) y `api\` (cola, temporales y logs de la API).
Para empezar de cero, cierre la app y borre esa carpeta.

## Notas
- Sin pesos de modelo se usa el motor clásico (`gelscope-classic`); para la U-Net vea `services/api/README.md`.
- `local\iniciar.cmd -NoApp` levanta solo la API; `-Port 8001` cambia el puerto (ajuste la URL en Configuración).
- Si cambia de equipo, copie la carpeta del proyecto y repita `preparar.cmd`.
