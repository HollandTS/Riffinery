@echo off
title Riffinery
cd /d "%~dp0"
set URL=http://localhost:5177

where node >nul 2>nul || (echo Node.js is needed to run Riffinery: https://nodejs.org & pause & exit /b 1)

rem the app's little web server (skipped when it is already running)
powershell -NoProfile -Command "try { (New-Object Net.Sockets.TcpClient('127.0.0.1',5177)).Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if errorlevel 1 start "Riffinery - server (close to quit)" /min cmd /c node tools\serve.js 5177

rem the VST + MIDI bridge (skipped when it is already running, or when Python is not installed)
powershell -NoProfile -Command "try { (New-Object Net.Sockets.TcpClient('127.0.0.1',5178)).Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if errorlevel 1 (
  where python >nul 2>nul && start "Riffinery - VST and MIDI bridge (close to quit)" /min cmd /c tools\start_vst_bridge.bat
)

timeout /t 2 /nobreak >nul

rem open it as its own app window (Chrome or Edge also allow MIDI directly), else in the default browser
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%URL%
) else if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
) else (
  start "" %URL%
)
