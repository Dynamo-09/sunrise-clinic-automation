@echo off
title Sunrise Clinic - Local WhatsApp Bridge
cd /d "%~dp0"
echo Starting Sunrise Clinic Local WhatsApp Bridge...
echo Dashboard will open at http://localhost:3000
start "" http://localhost:3000
node server.js
pause
