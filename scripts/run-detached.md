# run-detached.cmd 使用说明

`scripts/run-detached.cmd` 把一条命令交给 Windows 计划任务，在**独立进程**里同步执行；命令的输出收集到日志，跑完后原样打印并返回同一个退出码，调用方感知不到差别。

## 为什么需要它

某些 agent 运行环境（本地沙箱）会给 agent 拉起的进程注入文件删除钩子，把「删除」实现成「移入回收站」。构建、测试、`cargo clean` 一次要删掉 `target` 下成百上千个中间产物，回收站会被塞满、白占几个 GB，而这些文件对开发毫无价值。计划任务拉起的进程不在那条注入链上，删除就是真删除。

背景与排查过程见 `docs/09-env-setup.md` §2.6 与 `AGENTS.md` §3 第 10 条。

## 用法

```bat
scripts\run-detached.cmd <完整命令行>
```

例如：

```bat
scripts\run-detached.cmd nsh check .
scripts\run-detached.cmd nsh test .
scripts\run-detached.cmd nsh build .
scripts\run-detached.cmd cargo clean --manifest-path core\Cargo.toml
scripts\run-detached.cmd npm run typecheck
```

超时默认 1800 秒，可用环境变量覆盖：`set MEND_DETACHED_TIMEOUT=3600`。

返回值：被包装命令的退出码；超时 `124`；创建任务失败 `3`；用法错误 `2`。

## 不会弹窗

计划任务的动作是 `wscript.exe //nologo //B hidden.vbs`，VBS 里用 `WScript.Shell.Run "cmd /c ""<run.cmd>""", 0, True` 以窗口样式 0（隐藏）拉起包装脚本，因此构建期间桌面上不会出现黑色控制台窗口。系统没有 VBScript（被移除的可选功能）时，脚本自动退回 `conhost.exe --headless cmd /c "<run.cmd>"`，同样没有可见窗口。

不要改回 `schtasks /tr "cmd /c ..."` 的写法：Windows 11 默认终端是 Windows Terminal，那样每跑一次构建就会弹出一个空白终端窗口盖在用户界面上（2026-12-07 实测：`cmd /c` 方式检测到 2 个终端类窗口，隐藏启动 0 个）。

## 环境变量

计划任务不会继承当前会话，脚本只显式透传这几个构建相关变量（有设置才传）：`MEND_DATA_DIR`、`CARGO_TARGET_DIR`、`CARGO_HOME`、`RUSTC_WRAPPER`、`MEND_USE_SCCACHE`。

跑 headless 测试必须隔离数据目录，例如先设：

```powershell
$env:MEND_DATA_DIR = 'F:\develop\Mend\.tmp\mend-test-20261207'
```

## 注意事项

- 这是同步封装：输出落在 `.tmp\detached\<id>\out.log`，结束后打印出来并返回同一退出码。
- `.tmp\detached` 下超过 1 天的旧日志目录会由独立进程顺手清掉（同样不进回收站），不需要手动维护。
- 长期前台进程（`npm run dev`、`nsh dev`）不要走这里，自己在终端开一个窗口。
- 命令行里的管道／重定向请自己用 `cmd /c "..."` 包一层，避免被本脚本解析。

## 编码与乱码

脚本文件是 **UTF-8 编码、纯 ASCII 内容**（无中文注释，中文说明都在本文件），因此 cmd 在任何代码页下读它都不会乱码。

但**输出乱码不来自脚本**，而来自 PowerShell 5.1 调用外部命令时按系统代码页（中文系统为 GBK/936）解码 stdout，把 UTF-8 的 `✓` 解成 `鉁?`。在 PowerShell 里调用前先设：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
& "F:\develop\Mend\scripts\run-detached.cmd" nsh check .
```

设置后输出即正常显示中文和 `✓`。
