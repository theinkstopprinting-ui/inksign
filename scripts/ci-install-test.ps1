# Real Windows test of the InkSign installer (GitHub Actions, windows-latest).
# 1. fresh install          2. update over itself (runs the old uninstaller like a real update)
# 3. update over a damaged uninstaller (the 1.16 problem) — must still work
# 4. start InkSign and make sure it stays up     5. uninstall — settings in AppData must stay
$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$installer = (Resolve-Path "release\InkSign-Setup-$version.exe").Path
$dir = Join-Path $env:ProgramFiles 'InkSign'
$appData = Join-Path $env:APPDATA 'InkSign'

function Step($text) { Write-Host "`n=== $text ===" }
function Run($exe, $argList, $label, $seconds = 300) {
  $p = Start-Process -FilePath $exe -ArgumentList $argList -PassThru
  if (-not $p.WaitForExit($seconds * 1000)) {
    Get-Process | Where-Object { $_.ProcessName -match 'InkSign|Uninstall|old-uninstaller|Au_' } | Stop-Process -Force -ErrorAction SilentlyContinue
    throw "$label did not finish in $seconds s (an installer message box is probably waiting, e.g. 'InkSign cannot be closed')"
  }
  if ($p.ExitCode -ne 0) { throw "$label ended with exit code $($p.ExitCode)" }
  Write-Host "$label finished OK"
}
function UninstallEntries() {
  foreach ($root in 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall') {
    Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'InkSign*' }
  }
}
function CheckInstalled($label) {
  if (-not (Test-Path "$dir\InkSign.exe")) { throw "$label`: $dir\InkSign.exe is missing" }
  if (-not (Test-Path "$dir\Uninstall InkSign.exe")) { throw "$label`: the uninstaller is missing" }
  $v = (Get-Item "$dir\InkSign.exe").VersionInfo.ProductVersion
  if ($v -notlike "$version*") { throw "$label`: InkSign.exe is version $v, expected $version" }
  $e = @(UninstallEntries)
  if ($e.Count -ne 1) { throw "$label`: expected one InkSign entry in Apps, found $($e.Count)" }
  Write-Host "$label`: InkSign $v in $dir, Apps entry '$($e[0].DisplayName)'"
}

Step "1. Fresh install of $installer"
Run $installer '/S' 'Install'
CheckInstalled 'Fresh install'
New-Item -ItemType Directory -Force -Path $appData | Out-Null
Set-Content -Path "$appData\ci-marker.txt" -Value 'settings live here'

Step '2. Update over the installed version (runs its uninstaller first)'
Run $installer '/S' 'Update'
CheckInstalled 'Update'

Step '3. Update over a damaged uninstaller (wrong checksum, like InkSign 1.16 and 1.17.0)'
$u = "$dir\Uninstall InkSign.exe"
$bytes = [IO.File]::ReadAllBytes($u)
for ($i = $bytes.Length - 4; $i -lt $bytes.Length; $i++) { $bytes[$i] = $bytes[$i] -bxor 0x5A }
[IO.File]::WriteAllBytes($u, $bytes)
Run $installer '/S' 'Update over damaged uninstaller'
CheckInstalled 'Update over damaged uninstaller'

Step '4. Start InkSign'
$app = Start-Process -FilePath "$dir\InkSign.exe" -PassThru
Start-Sleep -Seconds 25
if ($app.HasExited) { throw "InkSign quit by itself after starting (exit code $($app.ExitCode))" }
$log = Join-Path $appData 'logs\inksign.log'
if (Test-Path $log) { Write-Host '--- last lines of inksign.log ---'; Get-Content $log -Tail 15 }
Get-Process -Name InkSign -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3
Write-Host 'InkSign started and kept running'

Step '5. Uninstall'
Run "$dir\Uninstall InkSign.exe" @('/S', "_?=$dir") 'Uninstall'
Start-Sleep -Seconds 2
if (Test-Path "$dir\InkSign.exe") { throw 'Uninstall left InkSign.exe behind' }
if (@(UninstallEntries).Count -ne 0) { throw 'Uninstall left the InkSign entry in Apps' }
if (-not (Test-Path "$appData\ci-marker.txt")) { throw 'Uninstall deleted the settings folder in AppData' }
Write-Host 'Uninstalled; settings folder kept'

Write-Host "`nAll installer tests passed for InkSign $version."
