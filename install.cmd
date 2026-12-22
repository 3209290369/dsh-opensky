@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo 未找到 Node.js。请先安装 Node.js 20 或更高版本，然后重新运行。
  echo https://nodejs.org/
  pause
  exit /b 1
)
if not exist "%~dp0setup.js" (
  echo 请完整解压 .tar.gz 压缩包，确认同一目录有 setup.js 后再双击运行。
  pause
  exit /b 1
)
node.exe "%~dp0setup.js" install
set "result=%errorlevel%"
pause
exit /b %result%
