$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$projectId = 'demo-pmc-mathematics-test'
$requiredPorts = @(9599, 8580, 5501, 5500, 5502, 5503)
$logDir = Join-Path $root 'logs'; $logFile = Join-Path $logDir 'launcher.log'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
Set-Content -LiteralPath $logFile -Value "PMC V13.2 Hotfix 5 Responsive Mobile LAN Test launcher started: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
function Log([string]$message) { $line = "[$(Get-Date -Format 'HH:mm:ss')] $message"; Write-Host $line; Add-Content -LiteralPath $logFile -Value $line }
function Test-Port([int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try { $a = $client.BeginConnect('127.0.0.1',$port,$null,$null); if (-not $a.AsyncWaitHandle.WaitOne(400)) { return $false }; return $client.Connected }
  catch { return $false }
  finally { $client.Close() }
}
try {
  Get-Command node -ErrorAction Stop | Out-Null; Get-Command npm -ErrorAction Stop | Out-Null
  Get-Command java -ErrorAction Stop | Out-Null; Get-Command firebase -ErrorAction Stop | Out-Null
  Get-Command python -ErrorAction Stop | Out-Null
  $nodeVersion = (& node -p "process.versions.node").Trim()
  if ([int]$nodeVersion.Split('.')[0] -ne 22) { throw "Node.js 22 is required. Detected $nodeVersion." }
  Log "Node.js: $nodeVersion"
  Log "Firebase CLI: $((& firebase --version 2>&1 | Out-String).Trim())"
  Log 'Building isolated emulator web output.'
  & python (Join-Path $root 'tools\build.py') --target emulator
  if ($LASTEXITCODE -ne 0) { throw 'Emulator bundle build failed.' }
  & python (Join-Path $root 'tools\emulator_preflight.py')
  if ($LASTEXITCODE -ne 0) { throw 'Emulator preflight failed.' }
  & python (Join-Path $root 'tools\source_security_audit.py')
  if ($LASTEXITCODE -ne 0) { throw 'Static source audit failed.' }
  & python (Join-Path $root 'tools\javascript_syntax_check.py')
  if ($LASTEXITCODE -ne 0) { throw 'JavaScript syntax validation failed.' }
  & node --check (Join-Path $root 'functions\index.js')
  if ($LASTEXITCODE -ne 0) { throw 'Cloud Functions JavaScript syntax validation failed.' }
  $busy = @($requiredPorts | Where-Object { Test-Port $_ })
  if ($busy.Count -gt 0) { throw "V13.2 emulator ports already in use: $($busy -join ', '). Close those processes before starting V13.2. V13.1.1 default ports are not reused." }
  $deps = @((Join-Path $root 'functions\node_modules\firebase-admin'),(Join-Path $root 'functions\node_modules\firebase-functions'))
  if (@($deps | Where-Object { -not (Test-Path $_) }).Count -gt 0) {
    Log 'Installing Cloud Functions dependencies (first run only).'
    Push-Location (Join-Path $root 'functions')
    try { & npm install; if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' } }
    finally { Pop-Location }
  }
  $env:GCLOUD_PROJECT = $projectId; $env:FIREBASE_PROJECT = $projectId
  $env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9599'; $env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8580'
  Log 'Starting Firebase emulators in a separate Command Prompt window.'
  $command = 'firebase emulators:start --config firebase.emulator.json --project demo-pmc-mathematics-test'
  $window = Start-Process -FilePath $env:ComSpec -ArgumentList @('/k',$command) -WorkingDirectory $root -PassThru
  Log "Emulator console process started (PID $($window.Id))."
  Log 'Waiting for Auth, Firestore, Functions, Hosting, Emulator Hub and Emulator UI ports.'
  $watch = [Diagnostics.Stopwatch]::StartNew(); $ready = $false
  while ($watch.Elapsed.TotalSeconds -lt 150) { $missing = @($requiredPorts | Where-Object { -not (Test-Port $_) }); if ($missing.Count -eq 0) { $ready=$true; break }; Start-Sleep -Seconds 2 }
  if (-not $ready) { throw 'Not all emulator ports became ready. Check the separate emulator window for errors. Test data was not seeded.' }
  Log 'All V13.2 emulator ports are responding.'
  Log 'Seeding disposable V13.2 emulator-only accounts.'
  & node (Join-Path $root 'functions\seed-emulator.js')
  if ($LASTEXITCODE -ne 0) { throw 'Emulator test-account seeding failed.' }
  Log 'SUCCESS: V13.2 Hotfix 5 Responsive Mobile LAN Test environment is ready.'
  Log 'Student portal (laptop): http://127.0.0.1:5500/student-portal.html'
  Log 'Admin portal (laptop): http://127.0.0.1:5500/admin-portal.html'
  Log 'Emulator Hub (laptop only): http://127.0.0.1:5502'
  Log 'Emulator UI (laptop only): http://127.0.0.1:5503'
  $lanIP = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.InterfaceAlias -match 'Wi-Fi|Wireless' } | Select-Object -First 1 -ExpandProperty IPAddress
  if ($lanIP) { Log "Student portal (phone): http://${lanIP}:5500/student-portal.html"; Log "Admin portal (phone): http://${lanIP}:5500/admin-portal.html" } else { Log 'Phone URL: find the laptop Wi-Fi IPv4 address with ipconfig, then use http://<IP>:5500/student-portal.html' }
  Log 'Keep the separate emulator console open. Stop it with Ctrl+C.'
  exit 0
} catch {
  Log "ERROR: $($_.Exception.Message)"
  Log 'No Firebase deploy command was run. Existing V13.1.1 environment was not touched.'
  exit 1
}
