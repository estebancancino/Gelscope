# Inicia la API en 127.0.0.1 y abre la app de escritorio, todo en este equipo.
# Al cerrar la app se detiene la API. Los datos quedan en local\datos\ (no se versionan).
#   -NoApp   solo levanta la API (útil para pruebas)
#   -Port    puerto de la API (por defecto 8000)
param([switch]$NoApp, [int]$Port = 8000)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$datos = Join-Path $PSScriptRoot 'datos'
New-Item -ItemType Directory -Force "$datos\api", "$datos\app" | Out-Null

$python = Join-Path $root 'services\api\.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { throw 'Falta preparar el ambiente: ejecute local\preparar.cmd primero.' }
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not $NoApp -and -not (Test-Path (Join-Path $root 'apps\desktop\out\main\index.js'))) {
  throw 'La app no está compilada: ejecute local\preparar.cmd primero.'
}

# API: un solo proceso, solo accesible desde este equipo (127.0.0.1)
$env:GELSCOPE_HOME = "$datos\api"
$env:GELSCOPE_ENGINE = 'auto'
$api = Start-Process -FilePath $python -ArgumentList @('-m','uvicorn','gelscope_api.main:create_app','--factory','--host','127.0.0.1','--port',"$Port") `
  -WorkingDirectory (Join-Path $root 'services\api') -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput "$datos\api\uvicorn.out.log" -RedirectStandardError "$datos\api\uvicorn.err.log"
try {
  $ok = $false
  for ($i = 0; $i -lt 100 -and -not $ok; $i++) {
    if ($api.HasExited) { throw "La API no pudo iniciar. Revise $datos\api\uvicorn.err.log" }
    try { $ok = (Invoke-WebRequest "http://127.0.0.1:$Port/v1/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { Start-Sleep -Milliseconds 300 }
  }
  if (-not $ok) { throw 'La API no respondió a tiempo.' }
  Write-Host "API local lista en http://127.0.0.1:$Port" -ForegroundColor Green

  if ($NoApp) { Write-Host 'Modo -NoApp: presione Ctrl+C para detener.'; Wait-Process -Id $api.Id; return }

  # App: datos propios en local\datos\app; la URL de la API local ya es la predeterminada
  $env:GELSCOPE_DATA_DIR = "$datos\app"
  Push-Location (Join-Path $root 'apps\desktop')
  & $electron .
  Pop-Location
}
finally {
  if ($api -and -not $api.HasExited) { Stop-Process -Id $api.Id -Force }
  Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object { $_.ParentProcessId -eq $api.Id } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
