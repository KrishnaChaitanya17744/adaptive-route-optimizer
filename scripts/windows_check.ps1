# Windows prerequisites check for Adaptive Route Optimizer (read-only, changes nothing)
# Run from the project root:  powershell -ExecutionPolicy Bypass -File scripts\windows_check.ps1

$ErrorActionPreference = "Continue"
$allGood = $true

function Write-Result($label, $ok, $detail, $fix) {
    $status = if ($ok) { "OK" } else { "MISSING" }
    $color = if ($ok) { "Green" } else { "Red" }
    Write-Host ("[{0}] {1}" -f $status, $label) -ForegroundColor $color
    if ($detail) { Write-Host "      $detail" -ForegroundColor Gray }
    if (-not $ok -and $fix) { Write-Host "      Fix: $fix" -ForegroundColor Yellow }
}

Write-Host "=== Adaptive Route Optimizer - prerequisites ===" -ForegroundColor Cyan

# 1. WireGuard
$wg = "C:\Program Files\WireGuard\wg.exe"
$wgOk = Test-Path $wg
$wgVer = if ($wgOk) { (& $wg --version) } else { "" }
Write-Result "WireGuard for Windows" $wgOk $wgVer "Install from https://www.wireguard.com/install/"
if (-not $wgOk) { $allGood = $false }

# 2. Project venv + Python version
$py = "venv\Scripts\python.exe"
$pyOk = Test-Path $py
$pyVer = if ($pyOk) { (& $py --version 2>&1) } else { "" }
Write-Result "Project venv (venv\Scripts\python.exe)" $pyOk $pyVer "python -m venv venv"
if (-not $pyOk) { $allGood = $false }
if ($pyOk) {
    $cfg = Get-Content "venv\pyvenv.cfg" -ErrorAction SilentlyContinue | Select-String "^home"
    if ($cfg -match "WindowsApps") {
        Write-Host "      Note: venv is built on Microsoft Store Python (self-updating). A python.org build is more robust." -ForegroundColor Yellow
    }
}

# 3. Requirements installed
if ($pyOk) {
    $missing = @()
    foreach ($line in Get-Content "requirements.txt") {
        $name = ($line -split "[<>=]")[0].Trim()
        if (-not $name) { continue }
        & $py -c "import importlib.util,sys; sys.exit(0 if importlib.util.find_spec('$name') else 1)" 2>$null
        if ($LASTEXITCODE -ne 0) { $missing += $name }
    }
    $detail = if ($missing.Count) { "missing: " + ($missing -join ", ") } else { "" }
    Write-Result "Python requirements" ($missing.Count -eq 0) $detail "venv\Scripts\python.exe -m pip install -r requirements.txt"
    if ($missing.Count -gt 0) { $allGood = $false }
}

# 4. Node.js / npm (UI only)
$node = Get-Command node -ErrorAction SilentlyContinue
$nodeVer = if ($node) { (& node --version) } else { "" }
Write-Result "Node.js (needed only for the desktop UI)" ([bool]$node) $nodeVer "winget install OpenJS.NodeJS.LTS"

# 5. Built-in tools
foreach ($tool in "ssh", "pktmon") {
    $t = Get-Command $tool -ErrorAction SilentlyContinue
    Write-Result "$tool (built into Windows)" ([bool]$t) $(if ($t) { $t.Source }) "Settings > Optional features"
}

# 6. Elevation
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($isAdmin) { Write-Host "[OK] Running elevated" -ForegroundColor Green }
else { Write-Host "[INFO] Not elevated - tunnel control, pktmon capture and 'wg show' need an elevated terminal" -ForegroundColor Yellow }

# 7. IPv6 default route (IPv4-only tunnel would not cover IPv6 traffic)
$v6 = Get-NetRoute -DestinationPrefix "::/0" -ErrorAction SilentlyContinue
if ($v6) { Write-Host "[WARN] IPv6 default route present on: $($v6.InterfaceAlias -join ', ') - see docs/TROUBLESHOOTING.md (IPv6)" -ForegroundColor Yellow }
else { Write-Host "[OK] No IPv6 default route (IPv4 tunnel covers all internet traffic)" -ForegroundColor Green }

Write-Host ""
if ($allGood) { Write-Host "ALL REQUIRED CHECKS PASSED" -ForegroundColor Green }
else { Write-Host "SOME REQUIRED CHECKS FAILED - see fixes above" -ForegroundColor Red }
