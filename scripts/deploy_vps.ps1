<#
.SYNOPSIS
  One-command VPS relay deployment over SSH (Windows' built-in OpenSSH).

.DESCRIPTION
  1. Makes sure this PC has a WireGuard client keypair (tunnel/keygen.py).
  2. Uploads vps_setup.sh, udp_echo.py and probe_agent.py to the VPS.
  3. Runs the setup on the VPS with this PC's public key (adds it as the peer).
  4. Reads the server's public key + endpoint back and finishes the local config
     (vps_ready = true).
  The private key never leaves this PC.
  Works from the project folder (uses its venv) and from the installed app (uses its backend and its data folder).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\deploy_vps.ps1 -VpsIp 140.238.1.2 -KeyFile $HOME\.ssh\oracle_vps
  powershell -ExecutionPolicy Bypass -File scripts\deploy_vps.ps1 -VpsIp 140.238.1.2 -DryRun
#>
param(
    [Parameter(Mandatory = $true)][string]$VpsIp,
    [string]$User = "ubuntu",
    [string]$KeyFile = $(if (Test-Path "$HOME\.ssh\aro_vps") { "$HOME\.ssh\aro_vps" } else { "$HOME\.ssh\id_ed25519" }),
    [int]$Port = 22,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$py = Join-Path $root "venv\Scripts\python.exe"
if (-not ($VpsIp -match '^\d{1,3}(\.\d{1,3}){3}$')) { throw "VpsIp must be an IPv4 address" }
$exe = Join-Path (Split-Path -Parent $root) "backend\aro-backend.exe"
if (Test-Path $py) { $tool = $py; $keygen = @("-m", "tunnel.keygen") }
elseif (Test-Path $exe) {
    $tool = $exe; $keygen = @("keygen")
    if (-not $env:ARO_HOME) { $env:ARO_HOME = Join-Path $env:APPDATA "Adaptive Route Optimizer\data" }
}
else { throw "found neither the project's venv ($py) nor the installed app's backend ($exe)" }
if ($User -notmatch '^[a-z_][a-z0-9_-]{0,31}$') { throw "User must be a Linux user name" }
if (-not $DryRun -and -not (Test-Path $KeyFile)) { throw "SSH key not found: $KeyFile (see docs/VPS_SETUP.md)" }


if (-not $DryRun -and -not (Get-Command ssh -ErrorAction SilentlyContinue)) {
    Write-Host "==> Windows' SSH client is missing, adding it (Windows asks for permission, takes a few minutes)" -ForegroundColor Cyan
    Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -Command Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0"
    $env:PATH += ";$env:SystemRoot\System32\OpenSSH"  # this window started before it was there
    if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) {
        throw "Windows could not add the SSH client. In Settings, search for 'optional features', add 'OpenSSH Client' and try again"
    }
}

$sshOpts = @("-i", $KeyFile, "-p", "$Port", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=15")
$target = "$User@$VpsIp"
$files = @("scripts\vps_setup.sh", "relay\udp_echo.py", "relay\probe_agent.py") | ForEach-Object { Join-Path $root $_ }

function Invoke-Step($what, [scriptblock]$action, $display) {
    Write-Host "==> $what" -ForegroundColor Cyan
    if ($DryRun) { Write-Host "    [dry-run] $display" -ForegroundColor Gray; return $null }
    return & $action
}

Push-Location $root
try {
    Invoke-Step "Client keypair" {
        & $tool @keygen | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "could not create the keypair (see above)" }
    } "keygen" | Out-Null
    $clientKey = if ($DryRun) { "<client-public-key>" } else {
        "$(& $tool @keygen --show-key)".Trim()
    }
    if (-not $DryRun -and $clientKey.Length -ne 44) { throw "could not read the client public key" }

    Invoke-Step "Upload setup files" {
        & ssh @sshOpts $target "mkdir -p /tmp/aro"
        if ($LASTEXITCODE -ne 0) { throw "ssh failed - check IP, user, key and that port $Port is open" }
        & scp -i $KeyFile -P $Port -o StrictHostKeyChecking=accept-new @files "${target}:/tmp/aro/"
        if ($LASTEXITCODE -ne 0) { throw "scp failed" }
    } "scp $($files -join ' ') ${target}:/tmp/aro/" | Out-Null

    $output = Invoke-Step "Run setup on the VPS (takes 1-3 minutes)" {
        # no 2>&1 here: PowerShell 5.1 would treat ssh's harmless warnings as a fatal error
        & ssh @sshOpts $target "sudo bash /tmp/aro/vps_setup.sh $clientKey" | Tee-Object -Variable out | ForEach-Object { Write-Host "    $_" }
        if ($LASTEXITCODE -ne 0) { throw "vps_setup.sh failed (see output above)" }
        $out
    } "ssh $target sudo bash /tmp/aro/vps_setup.sh $clientKey"

    if ($DryRun) {
        Write-Host "==> Finish local config" -ForegroundColor Cyan
        Write-Host "    [dry-run] keygen --server-key <from VPS> --endpoint <from VPS>" -ForegroundColor Gray
        return
    }
    $serverKey = ($output | Select-String '^SERVER_PUBLIC_KEY=(.+)$' | ForEach-Object { $_.Matches[0].Groups[1].Value.Trim() })
    $endpoint = ($output | Select-String '^SERVER_ENDPOINT=(.+)$' | ForEach-Object { $_.Matches[0].Groups[1].Value.Trim() })
    if (-not $serverKey -or -not $endpoint) { throw "could not read SERVER_PUBLIC_KEY / SERVER_ENDPOINT from the setup output" }

    Write-Host "==> Finish local config" -ForegroundColor Cyan
    & $tool @keygen --server-key $serverKey --endpoint $endpoint | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "local config failed" }

    Write-Host ""
    Write-Host "Done. Next, in the app: Settings > Restart as administrator, then Relay > Install tunnel, then Run checks." -ForegroundColor Green
    if ($tool -eq $py) {
        Write-Host "Or in an ELEVATED terminal in $root : venv\Scripts\python.exe -m tunnel.tunnel_manager install (then: verify)"
    }
    Write-Host "Remember: UDP 51820 must be allowed in the cloud firewall (docs/VPS_SETUP.md)." -ForegroundColor Yellow
}
finally { Pop-Location }
