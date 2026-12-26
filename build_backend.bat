@echo off
setlocal
cd /d "%~dp0"
python build.py || exit /b 1
cd backend
set "GOCACHE=%~dp0.gocache"
set "GOEXE=go"
where go >nul 2>nul
if errorlevel 1 (
  if exist "%USERPROFILE%\go\bin\go.exe" (
    set "GOEXE=%USERPROFILE%\go\bin\go.exe"
  ) else (
    echo Go 1.25+ not found in PATH or under %%USERPROFILE%%\go\bin.
    exit /b 1
  )
)
"%GOEXE%" build -trimpath -ldflags "-s -w" -o server.exe .
if errorlevel 1 exit /b 1
echo Built backend\server.exe
endlocal
