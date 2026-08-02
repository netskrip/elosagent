@echo off
title ElosAgent
cd /d "%~dp0"

echo.
echo     .----------------------------------------------------.
echo     .                                                    .
echo     .     E L O S   A G E N T                            .
echo     .                                                    .
echo     .     Web IDE Lokal - Vibe Coding - Hemat Token      .
echo     .                                                    .
echo     .----------------------------------------------------.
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

rem --- Cek node_modules ---
if not exist "node_modules" (
    echo.
    echo [INFO] Pertama kali? Menginstall dependencies + Playwright...
    echo.
    call npm install
    if %ERRORLEVEL% neq 0 (
        echo [ERROR] Gagal install dependencies.
        pause
        exit /b 1
    )
    echo [OK] Semua dependencies terinstall.
)

rem --- Start ---
echo.
echo [INFO] Menjalankan ElosAgent...
echo.
echo   Frontend : http://localhost:3105
echo   Backend  : http://localhost:7676
echo   API key  : Setup lewat web UI (Settings)
echo.
echo [INFO] Browser akan terbuka otomatis...

rem Buka browser setelah server siap
start "" cmd /c "timeout /t 5 /nobreak >nul & (start chrome http://localhost:3105 || start http://localhost:3105)"

rem Jalankan dev server (blocking)
call npm run dev

pause
