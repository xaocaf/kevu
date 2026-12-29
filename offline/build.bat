@echo off
setlocal
cd /d "%~dp0" || goto :fail

set "MODE=%~1"
set "APP=kevu"

if /i "%MODE%"=="clean" (
  if exist "env" rmdir /s /q "env"
  if exist "build" rmdir /s /q "build"
  if exist "dist" rmdir /s /q "dist"
)

if not exist "gui\assets\icon.ico" (
  echo [error] missing gui\assets\icon.ico
  goto :fail
)

set "BASE_PY=py -3"
py -3 --version >nul 2>&1
if errorlevel 1 set "BASE_PY=python"
%BASE_PY% --version >nul 2>&1
if errorlevel 1 (
  echo [error] python not found
  goto :fail
)

set "PY=env\Scripts\python.exe"
if not exist "%PY%" (
  echo [setup] creating env...
  %BASE_PY% -m venv env || goto :fail
)

echo [setup] installing dependencies...
"%PY%" -m pip install --upgrade pip >nul || goto :fail
"%PY%" -m pip uninstall -y PyQt6 PyQt6-Qt6 PyQt6-sip PyQt5 PyQt5-Qt5 PyQt5-sip PySide6 PySide6-Essentials PySide6-Addons PySide2 qtpy >nul 2>&1
"%PY%" -m pip install -r requirements.txt pyinstaller || goto :fail

if exist "%APP%.spec" del /q "%APP%.spec"
if exist "build" rmdir /s /q "build"
if exist "dist" rmdir /s /q "dist"

echo [build] building %APP%.exe...
"%PY%" -m PyInstaller --noconfirm --clean --onefile --windowed ^
  --name %APP% ^
  --icon "gui\assets\icon.ico" ^
  --add-data "gui;gui" ^
  --hidden-import webview.platforms.edgechromium ^
  --collect-all webview ^
  --collect-all pythonnet ^
  --collect-all clr_loader ^
  --workpath "build" ^
  --distpath "dist" ^
  main.py || goto :fail

if exist "%APP%.spec" del /q "%APP%.spec"
if exist "build" rmdir /s /q "build"
echo.
echo done: "%CD%\dist\%APP%.exe"
if /i "%MODE%"=="run" start "" "dist\%APP%.exe"
if not "%MODE%"=="" goto :end
pause
:end
exit /b 0

:fail
echo.
echo build failed.
pause
exit /b 1
