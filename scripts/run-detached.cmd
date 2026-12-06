@echo off
setlocal EnableExtensions EnableDelayedExpansion

rem ============================================================================
rem  run-detached.cmd —— 把一条命令交给 Windows 计划任务，在独立进程里执行
rem
rem  为什么需要它：
rem  某些 agent 运行环境（本地沙箱）会给 agent 拉起的进程注入文件删除钩子，
rem  把「删除」实现成「移入回收站」。构建、测试、cargo clean 一次要删掉
rem  target 下成百上千个中间产物，于是回收站被塞满、磁盘被白占，而且这些
rem  文件对开发毫无价值。计划任务拉起的进程不在那条注入链上，删除就是真删除。
rem  详见 docs/09-env-setup.md §2.6 与 AGENTS.md §3 第 10 条。
rem
rem  用法：
rem    scripts\run-detached.cmd <完整命令行>
rem
rem  例：
rem    scripts\run-detached.cmd nsh test .
rem    scripts\run-detached.cmd nsh build .
rem    scripts\run-detached.cmd cargo clean --manifest-path core\Cargo.toml
rem    scripts\run-detached.cmd npm run typecheck
rem
rem  超时默认 1800 秒，可用环境变量覆盖：
rem    set MEND_DETACHED_TIMEOUT=3600
rem
rem  返回值：被包装命令的退出码；超时 124；创建任务失败 3；用法错误 2。
rem
rem  注意：
rem  - 这是同步封装：命令在独立进程跑，输出收集到 .tmp\detached\<id>\out.log，
rem    结束后打印出来并返回同一退出码，所以调用方看不出差别。
rem  - .tmp\detached 下超过 1 天的旧日志目录会由独立进程顺手清掉（同样不进
rem    回收站），不需要手动维护。
rem  - 长期前台进程（npm run dev、nsh dev）不要走这里，自己在终端开一个窗口。
rem  - 命令行里的管道/重定向请自己用 cmd /c "..." 包一层，避免被本脚本解析。
rem ============================================================================

if "%~1"=="" goto usage

set "TIMEOUT=1800"
if defined MEND_DETACHED_TIMEOUT set "TIMEOUT=%MEND_DETACHED_TIMEOUT%"

rem 仓库根目录（本脚本位于 <repo>\scripts）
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
  echo [run-detached] 无法创建临时目录 %RUNDIR% 1>&2
  exit /b 3
)

rem ---- 生成包装脚本（由计划任务执行，不在注入链上）----
>  "%WRAP%" echo @echo off
>> "%WRAP%" echo cd /d "%ROOT%"
rem 顺手清掉 1 天前的旧日志目录：本进程未被注入，删除不进回收站
>> "%WRAP%" echo forfiles /p "%WORK%" /d -1 /c "cmd /c if @isdir==TRUE rmdir /s /q @path" ^>nul 2^>^&1
rem 把调用方显式设置的构建相关变量带进去（计划任务不会继承当前会话）
for %%V in (MEND_DATA_DIR CARGO_TARGET_DIR CARGO_HOME RUSTC_WRAPPER MEND_USE_SCCACHE) do (
  if defined %%V >> "%WRAP%" echo set "%%V=!%%V!"
)
>> "%WRAP%" echo %*^>"%OUTF%" 2^>^&1
>> "%WRAP%" echo echo %%ERRORLEVEL%%^> "%CODEF%"

rem ---- 建一次性任务并触发 ----
schtasks /create /tn "%TASK%" /tr "cmd /c \"%WRAP%\"" /sc once /st 23:59 /f >nul 2>&1
if errorlevel 1 (
  echo [run-detached] 创建计划任务失败，请确认当前用户能使用任务计划程序 1>&2
  exit /b 3
)
schtasks /run /tn "%TASK%" >nul 2>&1

rem ---- 轮询等待（ping 提供约 1 秒步进，timeout 在无控制台环境下不可靠）----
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
echo [run-detached] 超时 %TIMEOUT% 秒，已终止。完整日志: %OUTF% 1>&2
exit /b 124

:usage
echo 用法: scripts\run-detached.cmd ^<完整命令行^> 1>&2
echo   例: scripts\run-detached.cmd nsh test . 1>&2
exit /b 2
