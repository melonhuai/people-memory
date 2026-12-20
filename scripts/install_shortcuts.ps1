# Creates "People Memory" shortcuts on Windows:
#   - Desktop and Start menu: start the app (if needed) and open its window
#   - Startup folder: start the server quietly when you log in, so your phone can always reach it
# Run from the project folder:  powershell -ExecutionPolicy Bypass -File scripts\install_shortcuts.ps1
# Remove them again with:       powershell -ExecutionPolicy Bypass -File scripts\install_shortcuts.ps1 -Remove
param([switch]$Remove)

$root     = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$launcher = Join-Path $root "scripts\launcher.pyw"
$icon     = Join-Path $root "people_memory\static\icon.ico"
# Prefer a virtual environment with all the packages installed: ~\.people-memory\venv
# (a short path on purpose: Windows' 260-character path limit breaks pip in deep folders),
# then .venv inside the project, then the system Python.
$pyw = Join-Path $env:USERPROFILE ".people-memory\venv\Scripts\pythonw.exe"
if (-not (Test-Path $pyw)) { $pyw = Join-Path $root ".venv\Scripts\pythonw.exe" }
if (-not (Test-Path $pyw)) { $pyw = (Get-Command pyw.exe -ErrorAction SilentlyContinue).Source }
if (-not $pyw) { $pyw = (Get-Command pythonw.exe -ErrorAction Stop).Source }

$targets = @(
    @{ Path = [Environment]::GetFolderPath("Desktop");  Args = "`"$launcher`"" },
    @{ Path = [Environment]::GetFolderPath("Programs"); Args = "`"$launcher`"" },
    @{ Path = [Environment]::GetFolderPath("Startup");  Args = "`"$launcher`" --background" }
)

$shell = New-Object -ComObject WScript.Shell
foreach ($t in $targets) {
    $lnk = Join-Path $t.Path "People Memory.lnk"
    if ($Remove) { Remove-Item $lnk -ErrorAction SilentlyContinue; continue }
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath       = $pyw
    $s.Arguments        = $t.Args
    $s.WorkingDirectory = $root
    $s.IconLocation     = $icon
    $s.Description      = "Notes about people you meet"
    $s.Save()
    Write-Host "Created $lnk"
}
