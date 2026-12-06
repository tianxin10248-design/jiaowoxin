@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "JIAOWOXIN_WINDOW=1"
echo Starting Jiaowoxin...
if exist "%~dp0.venv\Scripts\python.exe" (
    "%~dp0.venv\Scripts\python.exe" "%~dp0start_jiaowoxin.py"
    goto check_result
)
where python >nul 2>nul
if %errorlevel%==0 (
    python "%~dp0start_jiaowoxin.py"
) else (
    py -3 "%~dp0start_jiaowoxin.py"
)
:check_result
if errorlevel 1 (
    echo Startup failed. Please send a screenshot of this window.
    pause
)
