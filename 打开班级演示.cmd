@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0code\open-workbench.ps1" -ClassroomDemo
if errorlevel 1 pause
