<# Build independent plugins and assemble them beside the unchanged official installer. #>
param(
  [Parameter(Mandatory=$true)][string]$RuntimeInput,
  [Parameter(Mandatory=$true)][string]$ProductionModules,
  [Parameter(Mandatory=$true)][string]$ProductionLock,
  [Parameter(Mandatory=$true)][string]$PayloadOutput,
  [Parameter(Mandatory=$true)][string]$BundleOutput,
  [Parameter(Mandatory=$true)][string]$HarnessRoot,
  [Parameter(Mandatory=$true)][string]$OfficialInstaller,
  [Parameter(Mandatory=$true)][string]$SuperDocSource
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Windows x64 build machine required' }
$Root = Split-Path -Parent $PSScriptRoot
$Expected = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'official-client.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$OfficialInstaller = (Resolve-Path -LiteralPath $OfficialInstaller).Path
if ((Get-Item -LiteralPath $OfficialInstaller).Length -ne $Expected.bytes -or (Get-FileHash -LiteralPath $OfficialInstaller -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Expected.sha256) { throw 'Official installer bytes do not match the reviewed release' }
if ((Get-AuthenticodeSignature -LiteralPath $OfficialInstaller).Status -ne 'Valid') { throw 'Official installer signature is not valid' }
if (Test-Path -LiteralPath $BundleOutput) { throw 'Use a new BundleOutput outside the source/input trees' }
$BundleOutput = [System.IO.Path]::GetFullPath($BundleOutput)
foreach ($InputRoot in @($Root, $RuntimeInput, $ProductionModules, $HarnessRoot)) {
  $InputPath = [System.IO.Path]::GetFullPath($InputRoot).TrimEnd('\')
  if ($BundleOutput -eq $InputPath -or $BundleOutput.StartsWith($InputPath + '\', [System.StringComparison]::OrdinalIgnoreCase)) { throw 'BundleOutput must be outside source and input directories' }
}
$PreviousCarrier = $env:DSH_CARRIER_ROOT
$PreviousRuntime = $env:DSH_AUDIT_RUNTIME
Push-Location $Root
try {
  $env:DSH_CARRIER_ROOT = [System.IO.Path]::GetFullPath($HarnessRoot)
  $NodeVersion = & node --version
  if ($LASTEXITCODE -ne 0 -or $NodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { throw 'Build requires Node >=24' }
  & npm.cmd run verify
  if ($LASTEXITCODE -ne 0) { throw 'Plugin build or business regression failed' }
  & node scripts/stage-offline.mjs --runtime $RuntimeInput --modules $ProductionModules --lock $ProductionLock --out $PayloadOutput
  if ($LASTEXITCODE -ne 0) { throw 'Offline audit plugin staging failed' }
  $env:DSH_AUDIT_RUNTIME = Join-Path $PayloadOutput 'runtime/win32-x64'
  & node --test scripts/office-preview-check.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Staged Office evidence preview failed actual conversion verification' }
  & node scripts/format-matrix-check.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Staged file components failed actual format verification' }
  $AuditBundle = Join-Path $BundleOutput 'packages/audit'
  & node scripts/pack-plugin-tarball.mjs $PayloadOutput $AuditBundle
  if ($LASTEXITCODE -ne 0) { throw 'Independent audit TGZ packaging failed' }
  Copy-Item -LiteralPath $OfficialInstaller -Destination (Join-Path $BundleOutput $Expected.filename)
  foreach ($File in @('official-client.json','Install-Audit.ps1','Install-Audit.cmd','setup-audit.mjs','install-offline-plugin.mjs')) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $File) -Destination (Join-Path $BundleOutput $File) }
  & node scripts/pack-source.mjs (Join-Path $BundleOutput 'corresponding-source.zip') $HarnessRoot $SuperDocSource
  if ($LASTEXITCODE -ne 0) { throw 'Corresponding source package failed' }
  Write-Host 'Independent client/plugins staged. Installed-client, runtime integration, UI and upgrade acceptance are still required.'
} finally {
  $env:DSH_CARRIER_ROOT = $PreviousCarrier
  $env:DSH_AUDIT_RUNTIME = $PreviousRuntime
  Pop-Location
}
