@echo off
cd /d "%~dp0"
if exist "..\bridge\RiffineryBridge.exe" (
  "..\bridge\RiffineryBridge.exe"
  pause
  exit /b
)
python -c "import pedalboard" 2>nul || (echo Installing pedalboard... & python -m pip install --user pedalboard)
python vst_bridge.py
pause
