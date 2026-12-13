# Printer Watch installer for Windows.
# Run it by pasting this into PowerShell:
#   irm https://kostabm.github.io/printer/install.ps1 | iex

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$base = 'https://kostabm.github.io/printer'
$dir  = Join-Path $env:USERPROFILE 'PrinterWatch'

Write-Host ''
Write-Host '  Setting up Printer Watch...' -ForegroundColor Cyan
Write-Host ''

# 1. Node.js (runs Printer Watch)
function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}
$node = Find-Node
if (-not $node) {
  Write-Host '  Installing Node.js. If Windows asks "Do you want to allow this app to make changes", click Yes.' -ForegroundColor Yellow
  try {
    winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements --silent | Out-Host
  } catch {
    Write-Host '  Could not install Node.js automatically.' -ForegroundColor Red
    Write-Host '  Install it from https://nodejs.org (the LTS button), then run this again.' -ForegroundColor Red
    return
  }
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $node = Find-Node
  if (-not $node) {
    Write-Host '  Node.js did not install. Install it from https://nodejs.org (the LTS button), then run this again.' -ForegroundColor Red
    return
  }
}
Write-Host "  Node.js: OK"

# 2. Stop an older copy of Printer Watch if one is running
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'server\.js' -and $_.CommandLine -match 'PrinterWatch|printer' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# 3. Download Printer Watch (your settings in config.json are kept)
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$files = 'server.js', 'index.html', 'setup.html', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'start-windows.bat'
foreach ($f in $files) {
  Invoke-WebRequest -UseBasicParsing -Uri "$base/$f" -OutFile (Join-Path $dir $f)
}
Write-Host "  Downloaded to $dir"

# 4. Start it in the background and open the setup page
$env:NO_BROWSER = '1'
Start-Process -FilePath $node -ArgumentList "`"$dir\server.js`"" -WorkingDirectory $dir -WindowStyle Hidden
Remove-Item Env:\NO_BROWSER
Start-Sleep -Seconds 2
Start-Process 'http://localhost:3999'

Write-Host ''
Write-Host '  Done! Finish setting up in the browser page that just opened.' -ForegroundColor Green
Write-Host '  (If it did not open, go to http://localhost:3999)'
Write-Host ''
