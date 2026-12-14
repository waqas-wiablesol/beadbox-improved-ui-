@echo off
title Beadbox
cd /d "%~dp0"
where bun >nul 2>nul || (echo Beadbox needs Bun. Install it with: npm install -g bun & pause & exit /b 1)
if not exist node_modules call bun install --frozen-lockfile --ignore-scripts || (pause & exit /b 1)
call bun scripts\web.ts %*
if errorlevel 1 pause
