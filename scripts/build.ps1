<#
Builds the Windows installer:
  1. the Python backend as dist\aro-backend\aro-backend.exe (PyInstaller, one folder)
  2. the Electron app + NSIS installer in ui\release\

Run from the project folder:
  powershell -ExecutionPolicy Bypass -File scripts\build.ps1            # everything
  powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -BackendOnly
Needs: venv with requirements-dev.txt installed, Node/npm, `npm install` done in ui\.
#>
param([switch]$BackendOnly)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$py = Join-Path $root "venv\Scripts\python.exe"
if (-not (Test-Path $py)) { throw "venv not found: create it and run: venv\Scripts\python.exe -m pip install -r requirements-dev.txt" }

Write-Host "[1/2] Backend (PyInstaller)" -ForegroundColor Cyan
& $py -m PyInstaller --noconfirm --clean --name aro-backend --console `
    --distpath dist --workpath build\pyinstaller --specpath build `
    --paths $root `
    --collect-submodules api --collect-submodules core --collect-submodules engine `
    --collect-submodules telemetry --collect-submodules tunnel --collect-submodules discovery `
    --collect-submodules monitor --collect-submodules relay `
    scripts\backend_entry.py
if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed" }

# Smoke test: the frozen backend must start and answer /api/health.
$token = [guid]::NewGuid().ToString("N")
$tok = New-TemporaryFile
Set-Content -Path $tok -Value $token -NoNewline -Encoding ascii
$home_ = Join-Path $env:TEMP ("aro-build-" + [guid]::NewGuid().ToString("N"))
$env:ARO_HOME = $home_
New-Item -ItemType Directory -Force (Join-Path $home_ "config") | Out-Null
Copy-Item config\profiles.json (Join-Path $home_ "config")  # the desktop app seeds this on first run
$p = Start-Process -FilePath "dist\aro-backend\aro-backend.exe" -ArgumentList "--port", "47198", "--token-file", $tok -PassThru -WindowStyle Hidden
try {
    $ok = $false
    for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
        Start-Sleep -Milliseconds 500
        try { $ok = (Invoke-RestMethod http://127.0.0.1:47198/api/health -TimeoutSec 2).ok } catch { }
    }
    if (-not $ok) { throw "frozen backend did not answer /api/health" }
    Invoke-RestMethod -Method Post http://127.0.0.1:47198/api/shutdown -Headers @{ Authorization = "Bearer $token" } | Out-Null
    Write-Host "      frozen backend answered /api/health" -ForegroundColor Green
} finally {
    if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item $tok, $home_ -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item Env:ARO_HOME
}
if ($BackendOnly) { return }

Write-Host "[2/2] Desktop app + installer (electron-builder)" -ForegroundColor Cyan
Push-Location ui
try {
    npm run dist
    if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }
} finally { Pop-Location }
Write-Host "Installer: ui\release\" -ForegroundColor Green
