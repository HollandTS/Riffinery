@echo off
cd /d "%~dp0"
python -c "import pedalboard" 2>nul || (echo Installing pedalboard... & python -m pip install --user pedalboard)
python vst_bridge.py
pause
