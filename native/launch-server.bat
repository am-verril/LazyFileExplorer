@echo off
rem Launches the LazyFileExplorer server detached, no console window.
cd /d "%~dp0.."
start "" /b pythonw server.py 8737 --no-browser
