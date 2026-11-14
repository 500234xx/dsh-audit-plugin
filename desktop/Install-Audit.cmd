@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Audit.ps1"
set "AuditSetupExitCode=%errorlevel%"
if not "%AuditSetupExitCode%"=="0" echo Setup failed. See the message above.
pause
exit /b %AuditSetupExitCode%
