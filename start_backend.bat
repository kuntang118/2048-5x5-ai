@echo off
setlocal
cd /d "%~dp0"
if not exist "backend\server.exe" (
  echo backend\server.exe not found. Run build_backend.bat first.
  pause
  exit /b 1
)
title 2048 Go backend
"backend\server.exe" -addr 127.0.0.1:8765
endlocal
