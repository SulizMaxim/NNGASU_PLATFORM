@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title NNGASU website launcher
set "PS1=%~dp0setup-nngasu.ps1"
if not exist "%PS1%" (
  echo ERROR: setup-nngasu.ps1 was not found.
  echo Extract the entire ZIP archive into one folder and run this BAT again.
  pause
  exit /b 1
)
where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo ERROR: Windows PowerShell was not found.
  pause
  exit /b 1
)
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Startup failed. See the PowerShell error above.
  pause
)
exit /b %RC%
