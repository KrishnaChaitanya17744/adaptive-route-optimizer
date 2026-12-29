<#
Run by the Windows installer (scripts\installer.nsh), not meant to be started by hand.

  install : if WireGuard for Windows is missing, download its MSI from wireguard.com, check that it is
            signed by WireGuard LLC, and install it silently.
  remove  : remove the tunnel service this app installed. It is recognised by its config path in this
            app's data folder, so other WireGuard tunnels are never touched.

Exit code 0 = nothing left to do, 1 = failed or the administrator prompt was declined.
-WhatIf does everything except the system change.
#>
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][ValidateSet("install", "remove")][string]$Action)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"  # the progress bar makes PowerShell 5.1 downloads crawl
# The installer is a 32-bit program, where $env:ProgramFiles would be "Program Files (x86)".
$wireguard = Join-Path $env:ProgramW6432 "WireGuard\wireguard.exe"
$site = "https://download.wireguard.com/windows-client/"

function Install-WireGuard {
    if (Test-Path $wireguard) { Write-Output "WireGuard is already installed"; return }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $page = (Invoke-WebRequest -UseBasicParsing $site -TimeoutSec 30).Content
    if ($page -notmatch "wireguard-$($cpu.ToLower())-[\d.]+\.msi") { throw "no WireGuard installer listed for $cpu" }
    $name = $Matches[0]

    $dir = Join-Path $env:TEMP ("aro-wg-" + [guid]::NewGuid().ToString("N"))
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $msi = Join-Path $dir $name
        Invoke-WebRequest -UseBasicParsing ($site + $name) -OutFile $msi -TimeoutSec 300
        $sig = Get-AuthenticodeSignature $msi
        if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "^CN=WireGuard LLC,") {
            throw "$name is not signed by WireGuard LLC ($($sig.Status))"
        }
        Write-Output "$name downloaded, signature valid"
        if ($PSCmdlet.ShouldProcess($name, "install")) {
            Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart DO_NOT_LAUNCH=1" -Verb RunAs -Wait
            if (-not (Test-Path $wireguard)) { throw "WireGuard setup did not finish" }
        }
    } finally {
        [IO.Directory]::Delete($dir, $true)
    }
}

function Get-AppTunnel {
    @(Get-CimInstance Win32_Service -Filter 'Name LIKE "WireGuardTunnel$%"' |
        Where-Object { $_.PathName -like "*\Adaptive Route Optimizer\data\tunnel\configs\*" })
}

function Remove-AppTunnel {
    foreach ($service in Get-AppTunnel) {
        $tunnel = $service.Name.Substring('WireGuardTunnel$'.Length)
        Write-Output "tunnel to remove: $tunnel"
        if ($PSCmdlet.ShouldProcess($tunnel, "remove tunnel service")) {
            Start-Process $wireguard -ArgumentList "/uninstalltunnelservice $tunnel" -Verb RunAs -Wait
            for ($i = 0; $i -lt 30 -and (Get-AppTunnel).Name -contains $service.Name; $i++) { Start-Sleep -Milliseconds 500 }
            if ((Get-AppTunnel).Name -contains $service.Name) { throw "tunnel $tunnel is still installed" }
        }
    }
}

try {
    if ($Action -eq "install") { Install-WireGuard } else { Remove-AppTunnel }
    exit 0
} catch {
    Write-Output "failed: $_"
    exit 1
}
