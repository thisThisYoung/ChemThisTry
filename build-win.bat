@echo off
chcp 65001 >nul
REM ============================================================
REM ChemThisTry Windows build script - double-click to run
REM
REM Prerequisites (install once):
REM   - Node.js 18+ (added to PATH)
REM   - Python 3 (added to PATH)
REM   - Visual Studio "Desktop development with C++" workload
REM   - Windows 10/11 SDK
REM
REM Run this file from the project root (the folder holding
REM package.json, i.e. right after extracting the release .zip).
REM
REM Why not `npm run dist:win`? That script uses the POSIX form
REM NODE_OPTIONS="--max-old-space-size=8192", which cmd.exe cannot
REM parse. This .bat sets the variable natively and calls
REM electron-vite / electron-builder directly, so it works in cmd
REM (and by double-click) with no Git Bash required.
REM
REM CANONICAL COPY: this file is regenerated from
REM   <skill>/chemthistry-src-package/assets/build-win.bat.tmpl
REM Edit it there, not here, or the next packaging run overwrites it.
REM ============================================================
setlocal enabledelayedexpansion

REM Version is baked in at packaging time. Do NOT try to read it here with
REM   for /f ... in ('node -p "require('./package.json').version"')
REM — the `')` inside that command closes the for-set early and cmd mis-parses it.
set CTT_VER=0.2.0

set NODE_OPTIONS=--max-old-space-size=8192
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set npm_config_electron_mirror=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
set npm_config_electron_builder_binaries_mirror=https://npmmirror.com/mirrors/electron-builder-binaries/

if exist "package.json" goto :havepkg
echo [ERROR] package.json not found in the current folder.
echo         Extract the release .zip first, then run this .bat inside
echo         the extracted folder (the one containing package.json).
pause
exit /b 1
:havepkg

where node >nul 2>nul
if not errorlevel 1 goto :havenode
echo [ERROR] Node.js was not found in PATH.
echo         Install Node.js 18 LTS or newer, reopen the terminal, retry.
pause
exit /b 1
:havenode

echo ============================================================
echo  ChemThisTry v!CTT_VER! - Windows build
echo ============================================================

echo [1/4] Installing dependencies (better-sqlite3 rebuilt for Electron ABI)...
call npm install
if errorlevel 1 goto :err

echo [2/4] Building main + renderer (electron-vite build)...
call npx electron-vite build
if errorlevel 1 goto :err

echo [3/4] Packaging Windows installer (electron-builder --win)...
call npx electron-builder --config electron-builder.js --win
if errorlevel 1 goto :err

echo [4/4] Done. Artifacts in release\ :
dir /b "release\*.exe" 2>nul
echo.
echo Installer: release\ChemThisTry Setup !CTT_VER!.exe
goto :end

:err
echo.
echo Build FAILED - see the output above.
pause
exit /b 1

:end
pause
