@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js。请先安装 Node.js 22.19 或更新版本：https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\wrangler\bin\wrangler.js" (
  where npm >nul 2>nul
  if errorlevel 1 (
    echo 未找到 npm。请重新安装 Node.js 22.19+，然后重试。
    pause
    exit /b 1
  )
  echo 正在安装依赖，请稍候...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo 依赖安装失败。
    pause
    exit /b 1
  )
)

node scripts\setup.mjs
set EXITCODE=%ERRORLEVEL%
if not "%EXITCODE%"=="0" pause
exit /b %EXITCODE%
