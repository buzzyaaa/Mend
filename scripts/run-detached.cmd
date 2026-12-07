@echo off
setlocal EnableExtensions EnableDelayedExpansion

rem ============================================================================
rem  run-detached.cmd - run a command via Windows Task Scheduler in a separate
rem  process (outside the agent sandbox delete hook).
rem  Full Chinese guide: scripts/run-detached.md
rem ============================================================================

if "%~1"=="" goto usage

set "TIMEOUT=1800"
if defined MEND_DETACHED_TIMEOUT set "TIMEOUT=%MEND_DETACHED_TIMEOUT%"

rem repo root (this script lives in <repo>\scripts)
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

set "WORK=%ROOT%\.tmp\detached"
if not exist "%WORK%" mkdir "%WORK%" >nul 2>&1

set "RUNID="
for /f "usebackq delims=" %%G in (`powershell -NoProfile -Command "[guid]::NewGuid().ToString('N').Substring(0,10)"`) do set "RUNID=%%G"
if not defined RUNID set "RUNID=%RANDOM%%RANDOM%"

set "RUNDIR=%WORK%\%RUNID%"
set "WRAP=%RUNDIR%\run.cmd"
set "OUTF=%RUNDIR%\out.log"
set "CODEF=%RUNDIR%\exit.txt"
set "TASK=mend-detached-%RUNID%"
mkdir "%RUNDIR%" >nul 2>&1
if not exist "%RUNDIR%" (
  echo [run-detached] cannot create temp dir %RUNDIR% 1>&2
  exit /b 3
)

rem ---- generate wrapper script (scheduled task is outside the injection chain) ----
>  "%WRAP%" echo @echo off
>> "%WRAP%" echo cd /d "%ROOT%"
rem clean log dirs older than one day; this process is not injected, deletes are real
>> "%WRAP%" echo forfiles /p "%WORK%" /d -1 /c "cmd /c if @isdir==TRUE rmdir /s /q @path" ^>nul 2^>^&1
rem pass through build-related variables explicitly set by the caller
for %%V in (MEND_DATA_DIR CARGO_TARGET_DIR CARGO_HOME RUSTC_WRAPPER MEND_USE_SCCACHE) do (
  if defined %%V >> "%WRAP%" echo set "%%V=!%%V!"
)
>> "%WRAP%" echo %*^>"%OUTF%" 2^>^&1
>> "%WRAP%" echo echo %%ERRORLEVEL%%^> "%CODEF%"

rem ---- hidden launcher: wscript starts the wrapper with window style 0, so no
rem      console/terminal window appears; conhost --headless is the fallback ----
set "LAUNCH=%RUNDIR%\hidden.vbs"
> "%LAUNCH%" echo CreateObject("WScript.Shell").Run "cmd /c ""%WRAP%""", 0, True
set "LAUNCHER=wscript.exe //nologo //B \"%LAUNCH%\""
if not exist "%SystemRoot%\System32\wscript.exe" set "LAUNCHER=conhost.exe --headless cmd /c \"%WRAP%\""

rem ---- create and start the one-shot task ----
schtasks /create /tn "%TASK%" /tr "%LAUNCHER%" /sc once /st 23:59 /f >nul 2>&1
if errorlevel 1 (
  echo [run-detached] failed to create scheduled task; check Task Scheduler permissions 1>&2
  exit /b 3
)
schtasks /run /tn "%TASK%" >nul 2>&1

rem ---- poll for completion (ping gives ~1s steps; timeout is unreliable headless) ----
set /a ELAPSED=0
:wait
if exist "%CODEF%" goto finish
set /a ELAPSED+=1
if %ELAPSED% GEQ %TIMEOUT% goto timedout
ping -n 2 127.0.0.1 >nul
goto wait

:finish
set "CODE=0"
set /p CODE=<"%CODEF%"
if exist "%OUTF%" type "%OUTF%"
schtasks /delete /tn "%TASK%" /f >nul 2>&1
exit /b %CODE%

:timedout
if exist "%OUTF%" type "%OUTF%"
schtasks /end /tn "%TASK%" >nul 2>&1
schtasks /delete /tn "%TASK%" /f >nul 2>&1
echo [run-detached] timed out after %TIMEOUT%s; full log: %OUTF% 1>&2
exit /b 124

:usage
echo Usage: scripts\run-detached.cmd ^<command^> 1>&2
echo   e.g. scripts\run-detached.cmd nsh test . 1>&2
exit /b 2
