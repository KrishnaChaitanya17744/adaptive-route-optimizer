<#
Tests the finished Setup file on a clean Windows PC (GitHub's, see .github\workflows\installer.yml).
It installs and removes the app and WireGuard for real, so don't run it on your own PC.

  1. no WireGuard    : Setup fetches and installs it, and the app starts
  2. uninstall       : the app goes, WireGuard stays
  3. WireGuard there : Setup leaves it exactly as it is, and the app starts
#>
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = "Stop"
if (-not $env:CI) { throw "This installs and removes programs. It only runs on a throwaway build machine" }

$wireguard = "$env:ProgramFiles\WireGuard\wireguard.exe"
function Assert($what, $ok) {
    if (-not $ok) { throw "FAIL  $what" }
    Write-Host "ok    $what" -ForegroundColor Green
}
function Get-Entry {
    Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall, HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall |
        Get-ItemProperty | Where-Object { $_.PSObject.Properties["DisplayName"] -and $_.DisplayName -like "Adaptive Route Optimizer*" }
}
function Install {
    $p = Start-Process $Setup -ArgumentList "/S" -PassThru -Wait
    Assert "Setup finished (exit code $($p.ExitCode))" ($p.ExitCode -eq 0)
    $entry = Get-Entry
    Assert "Windows lists the app" ($null -ne $entry)
    $script:uninstaller = ([regex]'"([^"]+\.exe)"').Match($entry.UninstallString).Groups[1].Value
    $script:app = Join-Path (Split-Path $uninstaller) "Adaptive Route Optimizer.exe"
    Assert "the app is in place" (Test-Path $app)
}
function Test-Start {
    $p = Start-Process $app -PassThru
    $ok = $false
    for ($i = 0; $i -lt 120 -and -not $ok; $i++) {
        Start-Sleep -Milliseconds 500
        try { $ok = (Invoke-RestMethod http://127.0.0.1:47110/api/health -TimeoutSec 2).ok } catch { }
    }
    Assert "the app starts and its measuring engine answers" $ok
    taskkill /PID $p.Id /T /F | Out-Null
    for ($i = 0; $i -lt 40 -and (Get-Process aro-backend -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
}

Assert "this PC has no WireGuard yet" (-not (Test-Path $wireguard))
Install
Assert "Setup installed WireGuard" (Test-Path $wireguard)
Test-Start

Start-Process $uninstaller -ArgumentList "/S" -Wait
for ($i = 0; $i -lt 120 -and ((Test-Path $app) -or (Get-Entry)); $i++) { Start-Sleep -Milliseconds 500 }  # it works from a copy of itself
Assert "uninstalling removes the app" (-not (Test-Path $app) -and -not (Get-Entry))
Assert "uninstalling leaves WireGuard" (Test-Path $wireguard)

# Installing it again would log a new Windows Installer event; not touching it logs none.
$since = Get-Date
Install
$events = @(Get-WinEvent -FilterHashtable @{ LogName = "Application"; ProviderName = "MsiInstaller"; StartTime = $since } -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match "WireGuard" })
Assert "Setup left the installed WireGuard alone" ($events.Count -eq 0)
Test-Start
Write-Host "PASSED" -ForegroundColor Green
