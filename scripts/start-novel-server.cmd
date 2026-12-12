@echo off
REM ============================================================
REM start-novel-server.cmd —— 转发壳。真正的启动逻辑在 launch-3001.mjs
REM
REM 2026-11-29 改版原因（前两版的失败证据都在 server.log 里）：
REM   旧版用 start "NovelSmith-3001" cmd /c ... 开新窗口，日志末尾留一个 ^C，
REM   任务 LastTaskResult=1。原因是用户身份的 ONLOGON 任务，父控制台收到 Ctrl+C
REM   会连坐杀掉子进程（0x8007042B PROCESS_ABORTED）；start 开的新窗口仍在同一个
REM   console group 里，躲不掉。
REM   serve.ps1 那条路则死在 Start-Process -UseNewEnvironment：
REM   node 初始化阶段报 Assertion failed: ncrypto::CSPRNG(nullptr, 0)。
REM
REM 现在：node scripts/launch-3001.mjs 用 spawn(detached:true, stdio:ignore) + unref()
REM 起 next，子进程自有进程组，与父控制台彻底断开（跟天道书院 supervisor 同一套）。
REM
REM ★ 本文件必须是 CRLF 行尾（cmd.exe 不执行 LF-only 批处理且不报错）。
REM ★ 不需要再 cd：launch-3001.mjs 用 import.meta.url 自己算仓库根。
REM 用法：双击运行，或由计划任务 NovelSmith-3001 调用
REM ============================================================

setlocal

set "REPO=C:\Users\Administrator\Projects\novel-smith"
set "NODE=C:\Program Files\nodejs\node.exe"
set "LAUNCHER=%REPO%\scripts\launch-3001.mjs"

"%NODE%" "%LAUNCHER%"
exit /b %errorlevel%
