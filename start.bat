@echo off
rem Class Manager startup script - double-click to run
rem Keep this window open for LAN access; others visit the LAN address shown below
pushd "%~dp0"

echo Current directory: %CD%

rem Prefer the project's own virtual environment; fall back to PATH python
set "PY="
if exist "%~dp0venv\Scripts\python.exe" (
    set "PY=%~dp0venv\Scripts\python.exe"
) else (
    where python >nul 2>&1 && set "PY=python"
)
if not defined PY (
    echo Python interpreter not found. Install Python 3.8+ or create the venv.
    pause
    exit /b 1
)

"%PY%" app.py
pause
