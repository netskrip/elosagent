@echo off
setlocal enabledelayedexpansion
title Git Push Helper

echo ================================================
echo                GIT PUSH HELPER
echo ================================================
echo.

REM ================= CONFIG =================
REM Set your repo URL here, or leave empty to be
REM prompted for it the first time you run this.
set "REMOTE_URL="
REM ===========================================

REM --- Check git is installed ---
where git.exe >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Git is not installed or not in PATH.
    echo         Install it from https://git-scm.com/
    pause
    exit /b 1
)

REM --- 1. Initialize if needed ---
git.exe rev-parse --is-inside-work-tree >nul 2>nul
if errorlevel 1 (
    echo [1/5] Initializing git repository...
    git.exe init
    if errorlevel 1 (
        echo [ERROR] git init failed.
        pause
        exit /b 1
    )
) else (
    echo [1/5] Already a git repository.
)

REM --- 2. Ensure remote "origin" exists ---
git.exe remote get-url origin >nul 2>nul
if errorlevel 1 (
    if "%REMOTE_URL%"=="" (
        set /p "REMOTE_URL=Enter GitHub repo URL (https://github.com/user/repo.git): "
    )
    if "!REMOTE_URL!"=="" (
        echo [ERROR] No remote URL provided.
        pause
        exit /b 1
    )
    echo [2/5] Adding remote "origin"...
    git.exe remote add origin "!REMOTE_URL!"
    if errorlevel 1 (
        echo [ERROR] Could not add remote. Fix it and run again.
        pause
        exit /b 1
    )
) else (
    echo [2/5] Remote "origin" already set.
)

REM --- 3. Make sure git identity is configured ---
git.exe config user.name >nul 2>nul
if errorlevel 1 (
    echo [!] Git identity not configured for this repo.
    set /p "UNAME=Enter your GitHub username: "
    set /p "UEMAIL=Enter your GitHub email: "
    if "!UNAME!"=="" set "UNAME=dev"
    if "!UEMAIL!"=="" set "UEMAIL=dev@localhost"
    git.exe config user.name "!UNAME!"
    git.exe config user.email "!UEMAIL!"
    echo [OK] Identity saved for this repository.
)

REM --- 4. Commit message ---
set "MSG=%~1"
if "%MSG%"=="" (
    for /f %%a in ('wmic os get localdatetime ^| findstr /r "[0-9]"') do set "DT=%%a"
    set "MSG=auto commit !DT:~0,8!-!DT:~8,6!"
)
echo Commit message: "%MSG%"

echo [3/5] Staging all changes...
git.exe add -A
if errorlevel 1 (
    echo [ERROR] git add failed.
    pause
    exit /b 1
)

echo [4/5] Committing...
git.exe commit -m "%MSG%"
if errorlevel 1 echo        ^(nothing to commit, continuing^)

REM --- 5. Verify we have at least one commit ---
git.exe rev-parse HEAD >nul 2>nul
if errorlevel 1 (
    echo [ERROR] No commits to push. Add some files first.
    pause
    exit /b 1
)

echo [5/5] Pushing to origin...
git.exe push -u origin HEAD
if errorlevel 1 (
    echo.
    echo [ERROR] Push failed. Common fixes:
    echo         1. Wrong credentials: use a Personal Access Token
    echo            instead of your account password.
    echo         2. Remote has commits you don't have:
    echo            run:  git.exe pull --rebase origin HEAD
    echo            then run this script again.
    pause
    exit /b 1
)

echo.
echo ================================================
echo   DONE! Code pushed to GitHub successfully.
echo ================================================
pause
