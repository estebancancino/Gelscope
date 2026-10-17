# Prepara el ambiente completamente local de Gelscope (API + app en este mismo equipo, sin VPS).
# Uso:  powershell -ExecutionPolicy Bypass -File local\setup.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Need($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "Falta '$cmd'. $hint" }
}
Need node 'Instale Node.js LTS desde https://nodejs.org'
Need npm  'Instale Node.js LTS desde https://nodejs.org'

# 1) Python 3.11+ para la API
$venv = Join-Path $root 'services\api\.venv'
if (-not (Test-Path "$venv\Scripts\python.exe")) {
  $py = $null
  foreach ($c in @('py -3.12', 'py -3.11', 'python')) {
    $parts = $c.Split(' ')
    try {
      $v = & $parts[0] $parts[1..($parts.Length)] -c 'import sys;print(sys.version_info[:2]>=(3,11))' 2>$null
      if ($v -eq 'True') { $py = $c; break }
    } catch {}
  }
  if (-not $py) { throw 'Se necesita Python 3.11 o superior (https://www.python.org).' }
  Write-Host "Creando entorno virtual con '$py'..."
  $parts = $py.Split(' ')
  & $parts[0] $parts[1..($parts.Length)] -m venv $venv
}
Write-Host 'Instalando dependencias de la API...'
& "$venv\Scripts\python.exe" -m pip install --quiet --upgrade pip
& "$venv\Scripts\python.exe" -m pip install --quiet -r "$root\services\api\requirements.txt"

# 2) App de escritorio
Write-Host 'Instalando dependencias de la app...'
npm install
if (-not (Test-Path 'node_modules\electron\dist\electron.exe')) { node node_modules\electron\install.js }
Write-Host 'Compilando la app y su módulo nativo para Electron...'
npm run build -w apps/desktop
npm run rebuild:electron -w apps/desktop

Write-Host ''
Write-Host 'Listo. Inicie Gelscope con:  local\iniciar.cmd' -ForegroundColor Green
