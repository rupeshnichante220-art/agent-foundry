# One-command demo run, from ANY terminal tab:
#   powershell -ExecutionPolicy Bypass -File C:\Users\10842\Downloads\forgex-factory\scripts\demo.ps1
# Asks for anything not already set in this tab. Tokens stay in this process only; nothing is written to disk.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Need($name, $label, $secret) {
  if ([Environment]::GetEnvironmentVariable($name, 'Process')) { Write-Host "$name already set"; return }
  if ($secret) {
    $s = Read-Host $label -AsSecureString
    $v = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  } else { $v = Read-Host $label }
  if (-not $v) { throw "$name is required" }
  [Environment]::SetEnvironmentVariable($name, $v.Trim(), 'Process')
}

Need 'FACTORY_BASE_URL'   'Model base URL (ends in /v1)'            $false
Need 'FACTORY_MODEL'      'Model name'                              $false
Need 'FACTORY_API_KEY'    'Model token (hidden while typing)'       $true
Need 'FACTORY_REPORT_URL' 'Factory Floor events URL (.../v1/events)' $false
Need 'FACTORY_TEAM_TOKEN' 'Factory Floor token (hidden)'            $true

$demo = Join-Path $root 'work\slugify-demo'
if (Test-Path $demo) { Remove-Item -Recurse -Force $demo }
New-Item -ItemType Directory -Force (Join-Path $root 'work') | Out-Null
Copy-Item -Recurse (Join-Path $root 'samples\js-strings') $demo
Write-Host "Running on a fresh copy: $demo"
node bin/run.js --repo work/slugify-demo --request "Add a slugify(str) function with tests" --no-watch
