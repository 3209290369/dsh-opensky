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
  echo 请先将整个 ZIP 解压到普通文件夹，再双击运行。
  pause
  exit /b 1
)
node.exe "%~dp0setup.js" install
set "result=%errorlevel%"
pause
exit /b %result%
