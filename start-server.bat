@echo off
cd /d "%~dp0"
echo Starting A-Math Arena Live Server...
start "" "http://localhost:3456"
node server.mjs
pause
