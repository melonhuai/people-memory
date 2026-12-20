# Start people-memory and share it privately with your other devices over Tailscale.
# Run from the project folder:   powershell -ExecutionPolicy Bypass -File scripts\start.ps1
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$port = if ($env:PM_PORT) { $env:PM_PORT } else { "5000" }

# 1) If Tailscale is installed, publish the app to your tailnet only (HTTPS, private).
$ts = Get-Command tailscale -ErrorAction SilentlyContinue
if (-not $ts -and (Test-Path "C:\Program Files\Tailscale\tailscale.exe")) { $ts = "C:\Program Files\Tailscale\tailscale.exe" }
if ($ts) {
    & $ts serve --bg $port | Out-Host
    Write-Host "Open the https://<this-pc>.<tailnet>.ts.net address above on your Mac or iPhone."
} else {
    Write-Host "Tailscale not found: the app will only be reachable on this PC."
}

# 2) Start the app (keeps running in this window; Ctrl+C to stop).
py -m people_memory.app
