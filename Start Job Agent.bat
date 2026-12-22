@echo off
cd /d "%~dp0"
if not exist "app\server.py" goto zip
py -3 --version >nul 2>&1
if not errorlevel 1 (
  py -3 app\server.py %*
  goto end
)
python --version >nul 2>&1
if not errorlevel 1 (
  python app\server.py %*
  goto end
)
echo Python is not installed. See step 2 in SETUP.md.
goto end
:zip
echo Extract the whole zip first, then open this file from the extracted folder.
:end
pause
