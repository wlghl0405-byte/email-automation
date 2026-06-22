@echo off
cd /d %~dp0

node server.js &

"C:\Users\MEGA\AppData\Local\Microsoft\WinGet\Packages\Ngrok.Ngrok_Microsoft.Winget.Source_8wekyb3d8bbwe\ngrok.exe" http 3000
