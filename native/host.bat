@echo off
rem Native messaging hosts must be an executable; this shim runs host.py.
cd /d "%~dp0"
pythonw host.py
