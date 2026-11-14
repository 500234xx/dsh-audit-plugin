@echo off
setlocal
if not exist "%~dp0Uninstall-DSH.ps1" (
  echo Uninstall-DSH.ps1 is missing. Extract the complete cleanup ZIP first.
  pause
  exit /b 1
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-DSH.ps1" %*
set "dshCleanupExit=%errorlevel%"
pause
exit /b %dshCleanupExit%

