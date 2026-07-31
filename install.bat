@echo off
title ElosAgent - Install
cd /d "%~dp0"

echo.
echo     E L O S   A G E N T   -   I N S T A L L
echo     =========================================
echo.

rem --- Cek Node.js ---
where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Node.js tidak ditemukan. Install dulu dari https://nodejs.org
    pause
    exit /b 1
)
echo [OK] Node.js ditemukan:
node -v
echo.

rem --- Install semua (npm + postinstall = Playwright Chromium) ---
echo [1/1] Installing all dependencies + Playwright Chromium...
echo       (ini mungkin butuh beberapa menit pertama kali)
echo.
call npm install
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Gagal install dependencies.
    pause
    exit /b 1
)
echo.
echo [OK] Semua dependencies terinstall.
echo.

echo     =========================================
echo     INSTALL SELESAI!
echo.
echo     Semua tools sudah siap pakai:
echo       [v] Node.js + TypeScript
echo       [v] Playwright + Chromium (browser testing)
echo       [v] Monaco Editor (code editor)
echo       [v] tree-sitter WASM (repo map)
echo       [v] Express + socket.io (backend)
echo       [v] React + Vite (frontend)
echo       [v] esbuild (syntax check)
echo       [v] OpenAI SDK (LLM provider)
echo.
echo     Selanjutnya:
echo       Double klik start.bat
echo       API key diisi lewat web UI (Settings)
echo     =========================================
echo.
pause
