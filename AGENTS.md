# AGENTS.md — 给后续接手的 Agent / 开发者

> 先读 `docs/11-native-shell.md`（0.4.0 重构后的当前架构与验证口径），再读本文件。`docs/01`–`10` 是历史设计记录，其中 Tauri/Vue/Vite/WebView 段落已被 0.4.0 取代。
> 决策、架构、数据模型与接口约定写进 `docs/`（提交到 GitHub）；开发日志、调研与个人/本机信息写进本地私有 `local/`（`.gitignore` 忽略，不推送）。架构或数据契约变化时回写对应 `docs/`，并在 `local/DEVLOG.md` 追加条目。

## 1. 项目定位

**Mend**：本地离线、存盘加密的个人密码管理器。

- 运行时：**Native Shell（nsh 0.7.2）**
- UI：**TSX 原生视图**（无 WebView / HTML / CSS 页面 / 前端打包器）
- 核心：**Rust**（`core/` = `mend-core`，SQLite + Argon2id + XChaCha20-Poly1305）
- 桥接：**混合应用**，`nsh.json` 的 `"rust": "native"`，TSX 从 `mend/native` 导入 `Vault`
- 平台：Windows / macOS / Linux 桌面优先，手机（iOS/Android）使用同一份自适应布局；Web 不是产品目标

## 2. 当前状态（0.4.0）

- 旧 Tauri 2 + Vue 3 代码已移除；`src/`、`src-tauri/`、Vite/Tailwind 配置不再存在。
- 数据兼容：应用 id 仍为 `com.mend.app`（更新签名绑定，不能改），但 `nsh.json` 的 `dataDir` 把数据目录改名为 `mend`（Windows `%APPDATA%\mend`）；库文件 `mend.db`、schema v6、Argon2 参数、XChaCha20 AAD 全部保持，旧目录的库首次启动时自动复制进新目录（`.mendbak` 容器仍在 core 里，但 UI 已不再提供导出/恢复）。
- 已保留：建库/解锁/锁定/改主密码、条目 CRUD、分类 CRUD（名称/颜色/emoji 图标）、搜索、排序、收藏、归档、回收站、预设值（左侧导航独立页面 + 表单字段旁快速新增）、强密码生成器、Markdown 备注、复制、打开网址、自动锁定、深浅色主题、中英文、**数据库文件自选**（打开/新建/恢复默认 + 在文件夹中显示）、**数据备份**（设置页独立卡片：整库快照+配置用主密码加密打成 zip，选位置保存；打开上次备份位置；恢复时同库替换/异库切换）。标签功能已移除：UI、状态、native DTO/API/service、i18n 与测试均已删除；旧库 `entries.tags` / `tag_defs` 仅为兼容历史库保留，不再对外暴露。
- 主要 UI 结构：桌面最左导航（密码列表 / 预设值）+ 分类侧栏 + 列表/卡片 + 行内操作（无详情面板/弹窗）；手机单栏（列表/卡片 + 分类 Sheet）。系统标题栏；搜索与圆形「新增」按钮在列表工具栏首行，设置/锁定在导航区，预设值入口在左侧导航栏。粘贴导入功能已移除（当前实现不好用，待换形式重做）。
- 测试：`nsh test .`（native cargo test + TSX headless）；`cargo test --manifest-path core\Cargo.toml`；`npm run typecheck`。
- 发布：`.github/workflows/release.yml` 打 `v*` tag 时构建 Windows/Linux/macOS 包、签名 OTA 包、生成签名 `latest.json` 并发布 GitHub Release，同步到 CNB Release。OTA 受 `scripts/ota-compat-check.mjs` 门禁控制：与上一版有 capabilities / native / 新 NSH 模块 / 宿主版本变更的版次只发整包（清单无 `package` 字段）；客户端另有跳版保护。0.6.17 曾因 capabilities 变更走 OTA 导致旧宿主启动失败，门禁与客户端保护就是为此加的。详见 `docs/10-release-update.md` §7.1。
- 启动诊断（0.4.1）：`Vault.init` 前置探测数据目录/库文件写权限，不可写返回 `db_readonly`（含路径），Fatal 页显示实际数据库路径；不静默换库。详见 `docs/11-native-shell.md` §4。
- 便携模式（免安装版）：发布包另出 `Mend-portable-<ver>-windows-x86_64.zip`，解压后 exe 同目录有 `data/` 即把全部业务数据放那里；安装版无 `data/`，仍用 `%APPDATA%\mend`。检测在 `native::service::portable_data_dir`，发布脚本 `scripts/build-portable-archive.mjs`，TSX 图标包目录取 `native.status().dataDir`。详见 `docs/11-native-shell.md` §4.3。

## 3. 硬性约束

1. **落盘即加密**：账号、密码、邮箱、手机号、备注、预设值在写入 SQLite 前必须在 Rust 侧加密；数据库文件中不得出现这些字段的明文。
2. **前端不直连数据库**：TSX 只通过 `mend/native` 的类型化接口读写；不接触 SQLite 连接或原始密钥。
3. **密钥不落盘**：主密码不存储；KEK 仅内存；DEK 由 KEK 包裹后存 `meta`；锁定/退出时清零会话密钥。
4. **离线优先**：业务数据零外发。会联网的只有三处，且都能在设置里关掉——更新检查（GitHub）、站点图标抓取（只请求条目自己填写的站点，**禁止**经过 Google s2 / DuckDuckGo 这类第三方图标服务，那会把整份站点清单交给别人）、以及用户在「图标资源」里主动点击的完整图标包下载（GitHub / CNB，默认不请求）。库文件本地单文件、整库加密；WebDAV 仍是未实现的预留。
5. **i18n 先行**：所有界面文案走 `locales/`，组件不硬编码中/英文字符串。
6. **原生导出的同步/异步分界**：默认同步（引擎线程执行，signal 写入天然在引擎线程）；只有「昂贵 CPU（Argon2id）或阻塞 I/O（文件对话框、备份读写）」才用 `async fn`，且昂贵段走 `nsh_core::prelude::blocking`。两条红线：
   - **同步导出里不能调 ambient 服务**（`data_dir()` 等），否则 panic `no reactive runtime`；所以 `init` 是 `async`，其余同步函数只读 `Backend.data_dir` 字段。
   - **`async fn` 里不能写 signal**：`async fn` 在 tokio 线程完成，续体不在引擎线程。约定「异步函数只返回数据，调用方的 `await` 续体（回到引擎线程）写 signal」，即 `status.set(await native.unlock(...))`。
   7. **公开仓库只放规则**：`docs/` 与 `AGENTS.md` 只收录开发规则、设计约定、验收标准；开发日志、调研与个人/本机信息只放 `local/`。
8. **不公开个人与本机信息**：代码、注释、文档、配置、提交信息中不得出现真实姓名、个人账号、邮箱、手机号、住址/城市、内网地址、绝对路径、SSH 材料、网络受限情况等；提交身份使用 GitHub noreply 邮箱。
9. **应用图标全局统一**：应用图标唯一源是 `assets/icon.png`（1024×1024 PNG），`nsh.json` 的 `"icon"` 指向它；窗口左上角标题栏、任务栏、系统托盘、安装包、exe 内嵌、macOS dock 等所有系统级显示位置都由它派生，禁止为某个位置单独维护另一套图。更换图标只替换这一张源文件，再重新 build/package 让派生产物（如 `.nsh/windows/icon.ico`）自动重生，不要手工维护 `.nsh/` 下的产物。按钮/菜单里的线性 UI 图标走第 11 条；`assets/*-core.json`（内置常用图标 bag）与 `icon-packs/`（随 Release 发布、按需下载到数据目录的完整图标 bag）是用户自定义分组图标与网站图标的体系，不受应用图标变更影响，不要混淆。换图标后必须逐处核对：左上角、任务栏、托盘、安装包/exe，确保全部一致。
10. **agent 会话里的构建/测试/清理必须走独立进程**：凡是会删除 `target/` 产物的命令（`nsh test` / `nsh build` / `nsh package` / `cargo build|check|test|clean`，以及任何批量删文件的脚本），在 agent 会话中必须通过 `scripts\run-detached.cmd <命令>` 执行，不允许直接在主会话里跑。原因：部分 agent 运行环境会给 agent 拉起的进程注入文件删除钩子，把删除实现成「移入回收站」，一次构建就能往回收站塞几千个中间产物、白占数 GB 磁盘；而计划任务拉起的进程不在注入链上，删除是真正的删除。2026-12-07 实测改造后跑构建与 headless，回收站零增长。前台常驻进程（`npm run dev`、`nsh dev`）不适用——它需要交互式窗口，由人自己开终端跑。

    标准调用方式（PowerShell，完整命令按原样传给脚本，不要额外包 `cmd /c`）：

    ```powershell
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $OutputEncoding = [System.Text.Encoding]::UTF8
    # 跑 headless 测试必须隔离数据目录，否则会碰真实库 / 用例失败；清空或用全新目录
    $env:MEND_DATA_DIR = 'F:\develop\Mend\.tmp\mend-test-20261207'
    & "F:\develop\Mend\scripts\run-detached.cmd" nsh test .
    ```

    - 前两行解决 PowerShell 5.1 按 GBK 解码外部命令 stdout 导致的 `鉁?` 乱码；脚本本身是 UTF-8 + 纯 ASCII + CRLF，中文说明见 `scripts/run-detached.md`。
    - 脚本会透传 `MEND_DATA_DIR` / `CARGO_TARGET_DIR` / `CARGO_HOME` / `RUSTC_WRAPPER` / `MEND_USE_SCCACHE`；其余环境变量来自注册表。
    - 脚本用 `wscript` 隐藏启动（没有 VBScript 时退回 `conhost --headless`），构建时不弹控制台窗口；不要改回裸 `schtasks /tr "cmd /c ..."`，那会每跑一次构建弹一个空白终端窗口。
    - 若报 `schtasks.exe` 被程序黑名单拦截，无法从会话内绕过，须请用户在 Security Center → Command Security → Program Blacklist 放行后重试。
    - 不删 `target/` 产物的纯检查（`nsh check .` / `npm run typecheck` / `prettier`）可直接跑。详见 `docs/09-env-setup.md` §2.6。
11. **UI 图标只从 Iconify 集合按需抽取，大包不进发布包**：按钮/菜单/工具栏等界面图标的唯一来源是 `lib/ui-icons.tsx` 的 `UI_ICON_SOURCES`（语义名 → `{ pack, name }`，每条注释写明使用位置），集合只能是 `icon-packs/lucide.json` 与 `icon-packs/lucide-extended.json`（对应 https://icones.js.org/collection/lucide 与 .../lucide-extended）。**换图标只改这个常量**，然后跑 `node scripts/gen-ui-icons.mjs`（从大包抽取用到的图标到 `assets/common.icon.json`）；两个大包只提交到 git，**任何代码都不要 import 它们**，只有 `common.icon.json` 会被打进 bundle。图标统一用带 `currentColor` 的单份 SVG + `<Image tintColor>` 运行时着色，**不要为每种主题色预生成多份 SVG 副本**（旧的 `assets/icons-tinted/`、`components/tinted-icons.ts`、`scripts/gen-tinted-icons.mjs` 已清理）。用户自定义的分组图标（soft3d / emoji）和网站图标不在此规则内。详见 `docs/09-env-setup.md`「UI 图标来源与按需打包」。

## 4. 工作约定

- 分支：**所有改动直接提交 `main`**，不再开功能分支、不走 PR（2026-12-06 起的约定）。`main` 上有 ruleset 保护（禁删除、禁强推、合并需三项 CI 检查通过），仓库管理员保留 `always` 绕行，所以直推可行；只有需要跑完整 CI 验证时，才临时开分支 + PR。历史遗留的 `feat/*`、`fix/*` 分支与 PR 已清理，不要新建同名分支。
- 提交：Conventional Commits（`feat:` / `fix:` / `docs:` / `chore:` …）。
- TSX：严格 TypeScript；原生 DTO 以 `.nsh/types/mend/native.d.ts` 为准，UI 侧类型从 `mend/native` re-export，避免漂移。
- Rust：`core` 不依赖 nsh/GUI；`native` 只做 DTO、路径、文件/备份编排与模块导出；业务规则优先留在 `core`。
- 日志：禁止打印密码、密钥、备注明文；安全事件只记录元信息。
- 版本号需同步：`nsh.json`、`package.json`、`core/Cargo.toml`（以及发布 tag）。

## 5. 每个新 PowerShell 会话（可选）

在仓库根目录直接 `nsh dev .` 即可。仓库根的 `.cargo/config.toml` 已用 `[env]`（`force = true`）把 Cargo 构建脚本的 `TMP`/`TEMP` 指到 `.cargo/tmp`，所以 Windows 上 cc-rs 的临时目录被拒问题不再要求先初始化会话。

需要以下增强时再执行（推荐，但非每个会话必做）：

```powershell
. .\scripts\dev-env.ps1
```

- 把 `CARGO_HOME` 指向仓库内 `.tools\cargo-home`（含完整 crate 缓存与镜像配置），避免编译 `.nsh/rust` 时去用户目录重新下载依赖而触发 `os error 5`，并加速构建；
- 统一当前会话 PATH：官方安装的 nsh（`%LOCALAPPDATA%\nsh\bin`）排在最前并清掉仓库内 `.tools\nsh\bin` 残留，再加入 cargo、MinGW、git、gh。

nsh 必须来自官方安装路径：仓库内拷贝放进 PATH 会让 `nsh dev` 创建 dev session 目录时必然报 `os error 5`（详见 `docs/11-native-shell.md` 第 8 节）。开发入口是 `npm run dev`（= `scripts/dev.mjs`，先清理旧宿主/旧 dev 会话再 `nsh dev .`；`npm run dev:raw` 才是裸 `nsh dev .`）；`nsh run` 仅用于 web/tui 等其他目标预览。不修改系统环境变量。nsh 安装方式见 `docs/09-env-setup.md`。

排查「改了代码但界面没变」时先确认三件事：**桌面上开的是不是旧打包版 `Mend.exe`**（读死 bundle）、是不是旧开发宿主窗口没关（`%LOCALAPPDATA%\nsh\dev-sessions` 里还留着端口记录）、以及 `.nsh/out/bundle.nshc` 是否为旧产物。`npm run dev -- --dry-run` 可先看会清理哪些进程。

## 6. 如何更新开发日志

完成一个可验证的小里程碑后，在 `local/DEVLOG.md` 顶部（最新在上）追加：

```markdown
## YYYY-MM-DD — <一句话标题>
- 改动：做了什么 / 涉及哪些文件
- 决策：关键取舍与原因
- 验证：命令、手动步骤、测试结果
- 遗留：未完成项或已知风险
```
