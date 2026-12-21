@echo off
rem Serves Duly at http://localhost:8000 so Google sign-in works.
rem Keep this window open while you use Duly. Close it to stop.
cd /d "%~dp0"
echo.
echo   Duly is running at http://localhost:8000
echo   Keep this window open while you use it. Close it to stop.
echo.
start "" http://localhost:8000
where python >nul 2>nul && (python -m http.server 8000 --bind 127.0.0.1) || (py -m http.server 8000 --bind 127.0.0.1)
pause
