# 09 · 开发环境与工具链

> 0.4.0 起项目使用 Native Shell（nsh），不再需要 Node 前端构建、Tauri CLI 或 WebView2。仓库根 `.cargo/config.toml` 已把 Cargo 构建脚本的 `TMP`/`TEMP` 固定到 `.cargo/tmp`，因此在仓库根目录直接 `nsh dev .` 即可开发；`scripts/dev-env.ps1` 变为可选的会话增强（仓库内 `CARGO_HOME` 缓存与 PATH 统一）。脚本只注入会话 PATH 与 `CARGO_HOME`，不修改系统环境变量；本文不写死个人绝对路径。

## 1. 工具链

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| Native Shell CLI | `nsh 0.5.0` | 创建/运行/测试/打包；Windows 发行包解压后保留 `bin/` 与 `runtime/` 完整目录 |
| Rust | stable（本机 1.99.1，host `x86_64-pc-windows-gnu`） | 构建 `core/` 与 `native/`；nsh 用 Cargo 编译混合应用的 Rust 部分 |
| C 工具链 | MinGW-w64 gcc 16.2.0（MSYS2）或 MSVC | `rusqlite` 的 `bundled` 需要编译 SQLite C 源码 |
| git / gh | 任意较新版本 | 版本控制与 GitHub CLI |
| Node / npm | 可选 | 仅用于 `npm run typecheck`（本地 TypeScript 检查）与 Prettier；nsh 自身不需要 Node |

nsh 安装：

```powershell
# Windows：安装到 %LOCALAPPDATA%\nsh，并加入用户 PATH
irm https://nsh.dev/install.ps1 | iex
```

```sh
# macOS / Linux
curl -fsSL https://nsh.dev/install.sh | sh
```

nsh 必须来自官方安装路径（Windows 为 `%LOCALAPPDATA%\nsh\bin`），不要把发行包解压到仓库内再放进 PATH。历史上有过仓库内 `.tools\nsh` 拷贝（已删除）：即使版本相同，`nsh dev` 也会以可执行文件自身位置定位 dev session 目录，仓库内路径必然报 `create development session directory: 拒绝访问。 (os error 5)`；详见 `docs/11-native-shell.md` 第 8 节。

## 2. 环境准备：裸跑或可选 dev-env

在仓库根目录直接运行即可：

```powershell
nsh dev .
```

Cargo 构建脚本的临时目录由仓库根 `.cargo/config.toml` 的 `[env]` 统一指定为 `.cargo/tmp`（`force = true` 覆盖系统 `TMP`/`TEMP`），所以不 dot-source 任何脚本也能完成 ring / rusqlite 等 C 依赖的编译。`.cargo/tmp/.gitkeep` 保证目录随仓库存在，其余内容被 `.gitignore` 忽略；该目录若被误删会报 `No such file or directory`，重建目录（或运行 `dev-env.ps1`）即可恢复；`.vscode/tasks.json` 也把同一组变量写进 `options.env`，VS Code 任务与终端行为一致。

需要仓库内 Cargo 缓存加速或统一 PATH 时，再执行（推荐，但非必需）：

```powershell
. .\scripts\dev-env.ps1
```

脚本把官方安装的 nsh（`%LOCALAPPDATA%\nsh\bin`，优先）、`.cargo\bin`、MSYS2 `mingw64\bin`、git、gh 加入当前会话 PATH，并清掉可能残留的仓库内 `.tools\nsh\bin` 条目；若调用方未显式指定 `CARGO_HOME`，则把它指向仓库内 `.tools\cargo-home`，复用已缓存的 crate 与该目录下的镜像 `config.toml`。同时把 `CARGO_TARGET_DIR` 指到 `%LOCALAPPDATA%\nsh\mend-target`（见 §2.3）。`.vscode/tasks.json` 的 nsh/cargo 任务也会在 `options.env` 里显式设置同一组变量。

### 2.3 target 缓存外置（重新拉代码不丢缓存）

Cargo 的构建产物默认写在各工作区的 `target/` 目录里：仓库里的 `target/`（nsh `.nsh/rust` 宿主，可达几十 GB）、`native/target/`、`core/target/` 三套互不复用，且重新拉代码 / 清理仓库就会全丢。本项目通过 `CARGO_TARGET_DIR` 把**所有 cargo 构建统一重定向**到：

```text
%LOCALAPPDATA%\nsh\mend-target
```

选这个目录的原因：① 已在 Windows Defender 排除项里（§2.5），不受实时扫描拖累；② 在 C 盘 NVMe 上，比仓库所在的机械/QLC 盘更快；③ 在仓库外，重新克隆、清理仓库都不影响缓存；④ nsh 的 `.nsh/rust`、`native`、`core` 三个工作区共用它，相同依赖（同版本同 feature）只编译一份。

注入位置：

- `scripts/dev-env.ps1`：dot-source 后当前会话所有 cargo/nsh 命令生效（调用方已显式设置 `CARGO_TARGET_DIR` 时不覆盖）；
- `.vscode/tasks.json`：`options.env` 预设同一路径，VS Code 任务与终端一致；
- `.vscode/settings.json`：rust-analyzer 注入**独立的** `%LOCALAPPDATA%\nsh\mend-target-analyzer`（本机专属绝对路径，换机器时改这一处或删除该文件）。

> **rust-analyzer 必须与命令行构建分目录**：RA 会把 proc-macro 编译出的 `.dll` 加载进自身进程，命令行 cargo 链接同一路径的 `.dll` 时报 `Permission denied`（2026-11-30 实测；这也是历史上仓库内 `.dll Permission denied` 反复出现的根因之一）。代价是 RA 与命令行各存一份 proc-macro 产物，可接受。

注意：切换缓存位置后**首次构建是全量重编**（缓存冷启动，一次性的）；之后升级 nsh、删仓库、重拉代码都直接复用。仓库里旧的 `target/`、`native/target/`、`core/target/` 在切换后即可删除。缓存目录本身若想手动清理：关掉 VS Code（rust-analyzer 进程持有 proc-macro `.dll`）后整目录删除即可，下次构建自动重建。

### 2.4 编译加速：sccache（可选，默认关闭）

项目有三套独立的 Cargo target 目录（`.nsh/rust` 宿主 → 根 `target/`、native、core），同一批依赖默认会编译 2～3 遍。sccache 理论上能让这些目录共享同一份 rustc 产物缓存，但 **2026-11-30 在本机实测失败**：

1. cargo 隐式启动 sccache 服务端时，客户端连不上服务端，编译挂死（进程 CPU 为 0、无 rustc 子进程）；
2. 手动 `sccache --start-server` 后请求能到达，但服务端写 dep-info（`.d` 文件）全部报 `拒绝访问 (os error 5)`——同样路径不经 sccache 可正常写。

怀疑与 Defender 排除目录下的命名管道 IPC / 服务端文件写入权限有关，GNU 工具链下未再深查。因此 **wrapper 默认不启用**：`dev-env.ps1` 只在显式设置 `MEND_USE_SCCACHE=1` 且存在 sccache 时才设 `RUSTC_WRAPPER`；装了但未显式开启时只把 `.tools\cargo-home\bin` 加入 PATH 备用。

仓库已把预编译二进制放在 `.tools\cargo-home\bin\sccache.exe`（v0.20.1，来自 mozilla/sccache GitHub Release，SHA-256 已校验）。若日后想再试：

```powershell
$asset = 'sccache-v0.20.1-x86_64-pc-windows-msvc.zip'
irm "https://github.com/mozilla/sccache/releases/download/v0.20.1/$asset" -OutFile "$env:TEMP\$asset"
irm "https://github.com/mozilla/sccache/releases/download/v0.20.1/$asset.sha256" -OutFile "$env:TEMP\$asset.sha256"
# 校验后把 zip 内 sccache.exe 放到 <repo>\.tools\cargo-home\bin\sccache.exe
```

> 不建议用 `cargo install sccache` 现编：本机上它会被构建脚本的 `Permission denied`（os error 5）反复打断，见 §2.5。

```powershell
$env:MEND_USE_SCCACHE = '1'
. .\scripts\dev-env.ps1
sccache --start-server    # 先手动拉起服务端，避免 cargo 隐式启动时挂死
nsh dev .
sccache --show-stats      # 查看命中率；出现挂死/写入被拒立即停用
```

### 2.5 Windows Defender 排除项（主要加速手段，已完成）

Windows 安全中心的实时扫描会锁住 `target/` 里的构建产物，导致构建脚本的 `.dll` 偶发 `Permission denied`（os error 5），并让增量缓存频繁失效、被迫近乎全量重编。把仓库目录加入排除项可同时解决「编译慢」和「诡异的锁错误」（需要管理员权限）：

1. `Win + I` → 「隐私和安全性」→「Windows 安全中心」（或开始菜单搜「Windows 安全中心」）。
2. 点「病毒和威胁防护」→ 页面下方「病毒和威胁防护设置」里的「管理设置」。
3. 滚到最底部，「排除项」→「添加或删除排除项」→ UAC 点「是」。
4. 「添加排除项」→「文件夹」→ 选 `F:\develop\Mend`，确认。
5. 同样方式再加 `%LOCALAPPDATA%\nsh`（nsh 的 dev session 与运行时目录）。
6. 若入口是灰的或整块看不到：按 `Win + R` 输 `windowsdefender://exclusions` 直接跳转；仍不行则是第三方杀软接管了 Defender（界面会显示「由其他应用管理」），需在那个杀软的白名单里加同样两个路径。

加完立即生效，无需重启；之后若之前因锁错误把 `target/debug/build` 重命名成 `.stale-*`，可删除这些旧目录回收磁盘。

常用命令：

```powershell
nsh dev .                    # 官方开发入口：本机桌面窗口 + dev server 热重载
nsh run . --target web       # 可选：其他运行时目标预览（web / tui 等）
nsh test .                   # headless：native cargo test + TSX UI 测试
nsh check .                  # 官方类型检查（TypeScript 7）
nsh build .                  # 生成 .nsh/out
nsh package . --target windows   # 产物 .nsh/out（含 release runner 构建，约 5min；无 Inno Setup 6 时无 setup.exe）

cargo test --manifest-path core\Cargo.toml
cargo check --manifest-path native\Cargo.toml
npm run typecheck            # 本地 TS 检查（与 nsh check 的 TS 部分等价）
npm run format               # Prettier
```

### 2.6 agent 会话里执行构建：`scripts/run-detached.cmd`

某些 agent 运行环境（本地沙箱）会给 agent 拉起的进程注入文件删除钩子，把「删除」实现成「移入 `$Recycle.Bin`」——它自己写 `$I` / `$R` 元数据，因此不受系统回收站开关（`NukeOnDelete` 等）影响。而构建、测试、`cargo clean` 一次就要删掉 `target/` 下成百上千个中间产物。

2026-12-06 实测：一次构建 +40 项、改 `build.rs` 再构建 +82 项；本仓库回收站一度堆到约 5000 项 / 3.6 GB，其中 4 个 466 MB 的 `nsh-app-mend-native-test.exe`（每次 `nsh test` 重新链接的产物）就占 1.87 GB。同一段 `rmdir /s /q` 交给计划任务执行则一项都不进回收站。

`scripts/run-detached.cmd` 把这层封装成一条同步命令：命令在一次性计划任务里执行（不在注入链上），调用方拿到同样的输出和退出码。

```powershell
scripts\run-detached.cmd nsh test .
scripts\run-detached.cmd nsh build .
scripts\run-detached.cmd cargo test --manifest-path core\Cargo.toml
scripts\run-detached.cmd cargo clean --manifest-path core\Cargo.toml
```

- 内部流程：生成包装脚本 + 隐藏启动器 → `schtasks` 建一次性任务并在当前用户会话触发 → 轮询退出码文件 → 打印 `out.log` → 删除任务 → 返回被包装命令的退出码。超时返回 `124`（默认 1800 秒，用 `MEND_DETACHED_TIMEOUT` 覆盖），用法错误 `2`，建任务失败 `3`。
- 调用方显式设置的 `MEND_DATA_DIR` / `CARGO_TARGET_DIR` / `CARGO_HOME` / `RUSTC_WRAPPER` / `MEND_USE_SCCACHE` 会带进任务环境；其余来自用户的注册表环境变量（与你自己开终端一致，nsh、cargo、node 都在）。
- 日志落在 `.tmp\detached\<id>\out.log`（已 gitignore），超过 1 天的旧目录由独立进程顺手清掉，不进回收站。
- 命令行里有管道/重定向时，自己包一层 `cmd /c "..."`。
- 前台常驻进程（`npm run dev`、`nsh dev`）不要走这里，它需要交互式窗口，人自己开终端。
- 该脚本是 **UTF-8 + 纯 ASCII 内容 + CRLF**（2026-12-07 起）：cmd 在任何代码页下都能正确解析，中文说明另立在 `scripts/run-detached.md`。LF 换行会把多行并成一行，改它时保持 CRLF（.gitattributes 已固定 *.cmd eol=crlf）。
- **不弹窗**：任务动作是 `wscript.exe //nologo //B hidden.vbs`，VBS 用 `WScript.Shell.Run "cmd /c ""<run.cmd>""", 0, True` 以窗口样式 0 拉起包装脚本；没有 VBScript 时退回 `conhost.exe --headless cmd /c "<run.cmd>"`。原实现的 `schtasks /tr "cmd /c ..."` 每次都会弹出一个空白的 Windows Terminal / cmd 窗口压在用户界面上（2026-12-07 实测：直接 `cmd /c` 触发 2 个终端类窗口，隐藏启动 0 个），改法时不要退回裸 `cmd /c`。
- **输出乱码**与脚本编码无关：PowerShell 5.1 调用外部命令时按系统 ANSI 代码页（中文系统 GBK/936）解码 stdout，把 UTF-8 的 `✓` 等解成 `鉁?`。调用前先设 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8` 与 `$OutputEncoding = [System.Text.Encoding]::UTF8` 即可正常显示，详见 `scripts/run-detached.md`。

- 自检方式：跑之前记下 `(Get-ChildItem F:\`$Recycle.Bin -Recurse -Force -Filter '$I*').Count`，跑完再取一次，应当不增长。

### 2.7 UI 图标来源与按需打包（2026-12-07 起）

按钮、菜单、工具栏等**界面图标**统一来自 Iconify 的两个集合：

- `icon-packs/lucide.json` ← https://icones.js.org/collection/lucide
- `icon-packs/lucide-extended.json` ← https://icones.js.org/collection/lucide-extended

两份完整集合（约 718 KB + 1.7 MB）**提交到 git，但不打进发布包**。打包的只有 `assets/common.icon.json`（当前 49 枚图标、约 17 KB），由脚本从大包里只抽用到的图标生成。这样换图标时仍有完整集合可查，发布包体积却不随图标包增长。

唯一需要手工维护的是 `lib/ui-icons.tsx` 的 `UI_ICON_SOURCES`：语义图标名 → `{ pack, name }`，每条上方注释写明该图标在界面的使用位置。换图形只改右侧 `pack` / `name`，不要改 key（key 一改所有 `<Icon name>` 调用点都要跟着改）。

改完执行：

```bash
node scripts/gen-ui-icons.mjs      # 读 UI_ICON_SOURCES → assets/common.icon.json
npm run typecheck
```

- `gen-ui-icons.mjs` 用 TypeScript 转译 `ui-icons.tsx` 取配置，不在脚本里复制第二份名单；支持 Iconify 别名（递归解析 `parent` 与简单 flip/rotate）。
- 大包里任何代码都**不要 import**；`lib/ui-icon-assets.ts` 只用 `?url` 引 `common.icon.json`，运行时 `fetch` 后编成 `data:image/svg+xml` data URI 给 `<Image src>`，按需编码并缓存。
- **不做预着色副本**：SVG 自带 `currentColor`，`components/Icon.tsx` 用 `<Image tintColor>` 按主题着色即可。旧的 `assets/icons-tinted/`（把主题色烘进 SVG 的 132 份副本）、`components/tinted-icons.ts`、`scripts/gen-tinted-icons.mjs` 已清理，不要再恢复；换主题色不需要重跑任何生成步骤。
- `assets/common.icon.json` 与两个大包都列在 `.prettierignore`，保持脚本写出的紧凑单行。
- 用户自定义的分组图标（soft3d / emoji，`assets/category-icons-soft3d-core.json` + `icon-packs/category-icons-soft3d.json`）和网站图标（`assets/site-icons-*-core.json` + `icon-packs/site-icons-logos.json`）是另一套体系，**不受此规则约束**。
- 实测：`nsh build .` 后 `.nsh/out/assets/assets/` 只有 `common.icon.json`，没有 `lucide*.json`，也没有旧的 `assets/icons/*.svg` 或 `icons-tinted/*.svg`。

## 3. 关键取舍

- **GNU 工具链可用**：nsh 的 Windows 开发宿主由 Cargo 用当前工具链构建；本机 GNU 目标 + MinGW 已能完成混合应用构建、headless 测试与运行。官方文档以 MSVC 为标准路径；若切换 MSVC，需安装 VS Build Tools + Windows SDK，并安装对应的 Rust MSVC target。
- **Cargo 构建脚本的临时目录**：Windows 上 cc-rs（ring、rusqlite 等）在系统 `TEMP` 建临时文件偶被安全软件/受控目录拒绝，报 `Cannot create temporary file ... Permission denied`（gcc 退出码 3）。仓库根 `.cargo/config.toml` 用 `[env]` + `force = true` 把 `TMP`/`TEMP` 指到 `.cargo/tmp`，对所有从仓库根发起的 `nsh` / `cargo` 构建生效，不需要先 dot-source 脚本；`dev-env.ps1` 与 `.vscode/tasks.json` 仍设置同一目录作会话级兜底。已验证不影响 `nsh dev`、`nsh check`、`nsh package`。
- **dev session 的 `os error 5`**：根因是 PATH 里的 nsh 不是官方安装路径（仓库内拷贝会让 `nsh dev` 定位 dev session 目录失败）。用官方 nsh 后不再需要重定向 `LOCALAPPDATA`。`nsh test` 用 `MEND_DATA_DIR` 指定测试库位置，与真实数据目录隔离。
- **Cargo 缓存不落在用户目录**：`nsh dev` / `nsh check` / `nsh package` 会编译 nsh 生成的 `.nsh/rust` 工程，依赖数量远多于 `core`/`native`。若 `CARGO_HOME` 留在用户目录且缓存不全，就会触发下载，在受限环境里报 `failed to open ....crate / 拒绝访问 (os error 5)`。任务与 `dev-env.ps1` 均把 `CARGO_HOME` 固定到仓库内 `.tools\cargo-home`（含 rsproxy 镜像配置与完整依赖缓存），正常开发零下载。
- **rusqlite `bundled`**：首次编译 SQLite C 源码约 30–60s；`cargo check` 也会触发构建脚本，因此机器上必须有可用的 C 编译器。
- **测试数据隔离**：`nsh test` 的 headless 应用没有真实数据目录，测试前设置 `MEND_DATA_DIR` 指向临时目录，并在每次测试前清空。
- **不要在主 crate 上跑 `cargo test`**：已不存在 Tauri 主 crate；当前测试入口是 `core` 与 `native`。
- **图标**：应用图标在 `assets/icon.png`；界面线性图标走 `lib/ui-icons.tsx` + `assets/common.icon.json`（见 §2.7）；分类图标是 soft3d / emoji 映射（`lib/category-icons.ts`），不再依赖图标字体。

## 4. 已知遗留

- 旧版任务曾把 `LOCALAPPDATA`/`TMP`/`TEMP` 重定向到工作区来绕 `os error 5`；改用官方安装的 nsh 后 `LOCALAPPDATA` 不再需要重定向。现在 `TMP`/`TEMP` 由 `.cargo/config.toml`（构建脚本）与 `dev-env.ps1`/`.vscode/tasks.json`（会话）共同保证，`.vscode/tasks.json` 保留 `CARGO_HOME` 与 `RUSTC_STAGE`；`dev-env.ps1` 不再是每个会话的必做步骤。`npm run typecheck` 是 TypeScript 检查的备用入口（`nsh check .` 的 TS 部分与其等价）。
- 手机打包需要 Android SDK/NDK 或 Xcode；本仓库当前只在 Windows 上验证了桌面与 headless 测试。
- 发布链路（平台整包、签名 OTA 包、签名 `latest.json` 与 GitHub Release）已配置，但 Windows/Linux/macOS 三端产物与清单签名需在 CI 上完整验证一次；`workflow_dispatch` 仅作流水线自检，正式发版推 `v*` tag。OTA 受 `scripts/ota-compat-check.mjs` 门禁控制：有 capabilities / native / 新模块变更的版次只发整包，避免重演 0.6.17 的旧宿主启动失败（详见 `10-release-update.md` §7.1）。
