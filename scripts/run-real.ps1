# Starts the factory on the real target. Prompts (hidden) for the tokens; nothing is written to disk.
#   powershell -ExecutionPolicy Bypass -File scripts\run-real.ps1
param(
  [string]$RepoUrl = 'https://github.com/rupeshnichante220-art/tankwise-forgex.git',
  [string]$Problem = 'problem.md'
)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

function Read-Secret($label) {
  $s = Read-Host $label -AsSecureString
  [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}

$env:NODE_OPTIONS = '--use-system-ca'
$env:FACTORY_UI_KIT = 'none'
if (-not $env:FACTORY_BASE_URL) { $env:FACTORY_BASE_URL = 'https://tokens.therixai.com/v1' }
if (-not $env:FACTORY_MODEL)    { $env:FACTORY_MODEL = 'qwen3-coder-next' }
if (-not $env:FACTORY_API_KEY)  { $env:FACTORY_API_KEY = Read-Secret 'LLM token (hidden)' }
if (-not $env:FACTORY_REPORT_URL) { $env:FACTORY_REPORT_URL = 'https://factory-floor.therixai.com' }
if (-not $env:FACTORY_TEAM_TOKEN) {
  $t = Read-Secret 'Factory Floor token (hidden, press Enter to skip reporting)'
  if ($t) { $env:FACTORY_TEAM_TOKEN = $t } else { Remove-Item Env:FACTORY_REPORT_URL }
}
if (-not (Test-Path $Problem)) { throw "Missing $Problem (the problem statement)" }
if (-not (Test-Path (Join-Path $HOME '.npmrc'))) { throw 'Missing ~\.npmrc (registry token)' }

Write-Host "Starting the factory on $RepoUrl (UI kit: none). Live view: node bin/monitor.js, then http://localhost:8787"
node bin/run.js --repo-url $RepoUrl --request-file $Problem
