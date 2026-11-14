# Developer-only bootstrap for a NEW copy of this handoff; not needed on WIN11-UU.
[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$SpecifyExe)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if (Test-Path (Join-Path $Root '.specify\integration.json')) {
    Write-Output 'Spec Kit already initialized. Do not run init --force again.'
    exit 0
}
if (-not (Test-Path -LiteralPath $SpecifyExe -PathType Leaf)) {
    throw 'Install official specify-cli 1.0.7 on the development machine first.'
}
Push-Location $Root
try {
    $env:PYTHONIOENCODING='utf-8'
    & $SpecifyExe init --here --force --non-interactive --integration generic '--integration-options=--commands-dir .specify/commands' --script ps --ignore-agent-tools
    if ($LASTEXITCODE -ne 0) { throw 'Spec Kit initialization failed.' }
    Write-Output 'Initialized. Reapply the handoff constitution/feature documents from the document package before implementation.'
} finally { Pop-Location }
