@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Khong tim thay Python trong PATH.
  pause
  exit /b 1
)
if exist app\backend\requirements.txt (
  python -m pip install -q -r app\backend\requirements.txt
)
python run_app.py --host 127.0.0.1 --port 8080 --open
pause
