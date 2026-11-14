<# One-time audit plugin setup for the original official client. Not a launcher. #>
param(
  [string]$ClientPath,
  [string]$HomeDirectory,
  [switch]$SkipOpen
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Quote-ProcessArgument([string]$Value) {
  '"' + ([regex]::Replace($Value, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
try {
  if (-not $ClientPath) { $ClientPath = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe' }
  $ClientPath = (Resolve-Path -LiteralPath $ClientPath).Path
  $ClientRoot = Split-Path -Parent $ClientPath
  $Running = @(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object {
    try { $_.Path -eq $ClientPath } catch { $false }
  })
  if ($Running.Count) { throw 'Please quit DeepSeek Harness, including its tray icon, then run setup again.' }
  if (-not $HomeDirectory) {
    $HomeDirectory = $env:DSH_HOME
    if (-not $HomeDirectory) { $HomeDirectory = Join-Path $env:USERPROFILE '.dsh' }
  }
  $HomeDirectory = [System.IO.Path]::GetFullPath($HomeDirectory)
  $Signature = Get-AuthenticodeSignature -LiteralPath $ClientPath
  if ($Signature.Status -ne 'Valid') { throw 'The installed official DSH executable does not have a valid signature. Reinstall the supplied official client.' }
  $PreviousNodeMode = $env:ELECTRON_RUN_AS_NODE
  $PreviousHome = $env:DSH_HOME
  $OutputPrefix = Join-Path ([System.IO.Path]::GetTempPath()) ('dsh-audit-setup-' + [guid]::NewGuid().ToString('N'))
  $OutputLog = $OutputPrefix + '.out.log'
  $ErrorLog = $OutputPrefix + '.err.log'
  $Succeeded = $false
  try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $env:DSH_HOME = $HomeDirectory
    $Arguments = @('--expose-internals', (Join-Path $PSScriptRoot 'setup-audit.mjs'), '--client-root', $ClientRoot, '--bundle-root', $PSScriptRoot, '--home', $HomeDirectory)
    # Wait for the actual Node-mode process. Native stderr alone is not failure.
    $Process = Start-Process -FilePath $ClientPath -ArgumentList (($Arguments | ForEach-Object { Quote-ProcessArgument $_ }) -join ' ') -PassThru -Wait -RedirectStandardOutput $OutputLog -RedirectStandardError $ErrorLog
    foreach ($Log in @($OutputLog, $ErrorLog)) { if (Test-Path -LiteralPath $Log) { Get-Content -LiteralPath $Log -Encoding UTF8 | ForEach-Object { Write-Host $_ } } }
    if ($Process.ExitCode -ne 0) { throw ('Audit setup failed. Diagnostics: ' + $OutputLog + ' ; ' + $ErrorLog) }
    $Succeeded = $true
  } finally {
    $env:ELECTRON_RUN_AS_NODE = $PreviousNodeMode
    $env:DSH_HOME = $PreviousHome
    if ($Succeeded) { Remove-Item -LiteralPath $OutputLog, $ErrorLog -Force -ErrorAction SilentlyContinue }
  }
  Write-Host 'Audit plugin setup completed. Later launches use the original DSH shortcut.'
  if (-not $SkipOpen) {
    $PreviousHome = $env:DSH_HOME
    try { $env:DSH_HOME = $HomeDirectory; Start-Process -FilePath $ClientPath }
    finally { $env:DSH_HOME = $PreviousHome }
  }
} catch {
  Write-Host $_.Exception.Message
  exit 1
}
