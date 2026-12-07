# 10 · 发布、应用更新与 OTA（0.4.0 / Native Shell）

> 0.4.0 已移除 Tauri，发布与更新改为 Native Shell 的 `nsh package`、`nsh publish`、`nsh update-manifest`。
> 应用更新与 OTA 共用 `nsh.json` 的 `"updater"` 配置与同一份 `latest.json`。OTA 受发布门禁控制，详见 §7.1 与 §8。

## 1. 更新模型

- **应用更新（整包）**：检查并下载平台压缩包（Windows zip、Linux/macOS tar.gz），替换应用并重启。`checkForUpdate` / `downloadUpdate` / `installAndRestart`。整包会替换外壳与原生层，任何变更都能安全下发。
- **OTA 更新（代码包，受门禁控制）**：下发签名包（`.nshpkg`，内容为 TSX + 资源），应用下次启动时运行。`checkForPackage` / `downloadPackage` / `restartToPackage`。**只有与上一版无兼容性变更的版次才发**——发布流水线用 `scripts/ota-compat-check.mjs` 比对 capabilities / native / 新 NSH 模块 / 宿主版本，有变更则清单不带 `package` 字段，客户端只看到整包更新。客户端另有跳版保护（§8）。
- 客户端先查 OTA、再查整包；外壳落后或跳版时跳过 OTA 直接推整包。
- 校验：清单签名、应用 id、版本只升不降、HTTPS、压缩包大小与 SHA-256、包签名与根证书、构建号（回滚保护）。

## 2. 一次性密钥配置

```sh
nsh keygen keys/root      # 根密钥，离线保管 root.secret
nsh keygen keys/release   # 发布密钥，CI 持有 release.secret
nsh keygen keys/update    # 清单密钥，CI 持有 update.secret
nsh certify --root keys/root.secret --key keys/release.pub \
  --apps com.mend.app -o keys/release.cert
```

- 仓库只提交 `keys/root.pub`、`keys/release.pub`、`keys/release.cert`、`keys/update.pub`。
- 私钥在 `keys/*.secret`（被 `.gitignore` 忽略）或 GitHub Actions secrets 中，不入库。
- 根密钥私钥离线保管；泄露即等于所有已装应用信任该根。

`nsh.json` 写入更新来源与信任根：

```json
{
  "id": "com.mend.app",
  "version": "0.4.0",
  "build": 1,
  "updater": {
    "github": "buzzyaaa/Mend",
    "publicKey": "<keys/update.pub 的内容>",
    "packages": { "roots": ["<keys/root.pub 的内容>"] }
  }
}
```

## 3. GitHub Actions 密钥

在仓库 Settings → Secrets and variables → Actions 添加：

- `NSH_RELEASE_KEY`：`keys/release.secret` 的内容
- `NSH_RELEASE_CERT`：`keys/release.cert` 的内容（也可只提交 cert，工作流直接使用仓库文件）
- `NSH_UPDATE_KEY`：`keys/update.secret` 的内容

## 4. CI（`ci.yml`）

- `core-test`：`cargo test --manifest-path core/Cargo.toml`。
- `native-check`：`cargo check --manifest-path native/Cargo.toml`。
- `app-check`：安装 nsh，`nsh check .` 与 `nsh test .`。

**CI 加速约定**：`ci.yml` 与 `release.yml` 统一使用两个本地复合 action：

- `.github/actions/setup-nsh`：把 NSH 安装到 `${{ runner.temp }}/nsh`，按 `NSH_VERSION + OS + 架构` 缓存；缓存命中直接复用，不再下载。缓存未命中时对安装脚本与发布包下载各重试 5 次，规避 GitHub Release CDN 偶发 `618 jwt:expired`（官方 `install.sh` / `install.ps1` 用裸 `curl` / `Invoke-WebRequest`，失败一次就中断 workflow）。安装后校验 `nsh --version` 与锁定的外壳版本一致。
- `.github/actions/setup-rust-cache`：把 `CARGO_TARGET_DIR` 统一到 `${{ runner.temp }}/mend-cargo-target`；`nsh` 生成的 `.nsh/rust` 宿主、`native`、`core` 三套工作区共用同一 target，避免每次构建/发布重新编译同一批依赖。缓存用 `Swatinem/rust-cache@v2.9.3`（`cache-directories` 指向共享 target、`cache-targets: false`、`cache-on-failure: true`），key 自动包含 rustc 版本与 `CARGO_*` 环境变量，`env-vars: NSH_VERSION` 让外壳升级自动失效，`shared-key` 承接 CI/Release namespace 隔离；**刻意不传 `workspaces`**，因为每次发版都会把 `mend-core`/`mend-native` 的版本号写进 `core`/`native` 的 `Cargo.toml`/lock，一旦把这些文件纳入 key 就会每次发版都冷缓存（0.6.27/0.6.28 实测 `No cache found`），依赖增删交给 cargo 自己处理。

**Action 版本与 Node 24**：GitHub runner 已把 action 强制跑在 Node 24 上，仍声明 `node20` 的 action 会给每个 job 挂一条弃用注解。本项目统一停在「首个声明 `node24` 的 major」，不追更新的 major：`checkout@v5`、`cache@v5`、`upload-artifact@v6`（v5 仍 node20）、`download-artifact@v7`（v6 仍 node20）、`softprops/action-gh-release@v3`。升版本前先看上游仓库的 `action.yml` 里 `runs.using` 的实际值，不要凭记忆；同时核对 breaking changes 是否影响我们的用法（本项目 download 只用 `merge-multiple`，因此 v5 起「按 ID 单包下载不再嵌套目录」的变化不影响）。`Swatinem/rust-cache@v2.9.3` 与 `signpath@v3` 已是 node24，`dtolnay/rust-toolchain@stable` 是 composite action 不含 node runtime，都不用动。

不使用第三方 GitHub 镜像作为 CI 默认源：runner 到 GitHub 本身很快，镜像只把偶发故障换成另一处不稳定源，且校验和也来自镜像时没有完整性收益。也不为 CI 引入 Docker 镜像——容器只能覆盖 Linux job，Windows/macOS 仍需原生安装，镜像维护成本高于缓存收益。

## 5. 发布流程（`release.yml`）

打 `v*` tag 或手动触发：

1. **package**：矩阵构建 Windows / Linux / macOS 平台压缩包，上传 artifact。
   - Windows：VS Build Tools + Rust（默认目标即可）。`nsh package --target windows` 除 zip 外还会生成 Inno Setup 脚本 `Mend.iss`，并在检测到 `ISCC.exe` 时编译出 `Mend-setup.exe`。CI 先探测 Inno Setup 6，缺失则用 `choco install innosetup` 兜底；随后用 `scripts/patch-installer.mjs` 给 `Mend.iss` 打补丁（输出名改为 **`Mend-<version>-setup.exe`**，加入 `[Languages]` 的 `en` / `zh` 与 `ShowLanguageDialog=yes`、`LanguageDetectionMethod=uilanguage`、`UsePreviousLanguage=yes`，并把仓库内的 `installer/ChineseSimplified.isl` 拷到脚本目录按相对路径引用——GitHub runner 自带的 Inno Setup 不含这份非官方翻译），再用 ISCC 重编译。最终安装器为当前用户级、双击原地覆盖升级，保留 `%APPDATA%\com.mend.app` 的数据，并作为独立 artifact 上传。补丁还会把压缩从默认 `lzma2` 提到 `lzma2/ultra64`（64MB 字典，实测安装载荷再小约 1.8MB）。
   - Linux：安装 `libgtk-4-dev clang libwebkitgtk-6.0-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev`。
   - macOS：`rustup target add aarch64-apple-darwin x86_64-apple-darwin`。
   - 体积优化：`package` job 用 `CARGO_PROFILE_RELEASE_OPT_LEVEL=z` / `CARGO_PROFILE_RELEASE_LTO=thin` / `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1` 覆盖 nsh 为 mixed app 生成的 host 工程默认 release profile（该工程没有 `[profile.release]`，默认 opt-level=3 且无 LTO）。实测 `Mend.exe` 63,052,288 → 28,491,264 B，更新 zip 32,173,173 → 17,558,159 B（本地 `nsh package` 全流程构建约 16 分钟）。Windows 的带版本号更新包在 `nsh package` 之后再用 7-Zip 的 `-tzip -mx=9` 重压（仍是标准 deflate zip，更新器可直接用），再降到 16,418,808 B；CNB 变体同样处理，且两份归档都过 `7z t` 校验后才上传。合计比原包小约 15.8MB（-49%）。
2. **compat**：先运行 `node scripts/ota-compat-check.mjs` 判定本次能否发 OTA。脚本比对当前 HEAD 与上一版 tag 的 `nsh.json` capabilities、`native/` 与 `core/` 的实质源码、TS/TSX 新增的裸模块 import 与全局 `fetch`、以及 `release.yml` 的 `NSH_VERSION`；任一有变则 `ota_eligible=false`（过滤掉 Cargo 里本 crate 的版本号递增，避免每次发版都误判）。结果作为 job output 传给 ot-package 与 manifest。
3. **ot-package**：在 Windows 上运行 `nsh publish`，用 `NSH_RELEASE_KEY` / `NSH_RELEASE_CERT` 签名产出 `dist/com.mend.app-<build>.nshpkg`。**总是构建**，但是否进入 manifest / Release 由 compat 结果决定。签名密钥缺失时 job 直接失败。
4. **package（CNB 变体，仍在 package job 内）**：每个平台除原版外再打一份——临时把 `nsh.json` 的 `updater` 从 `github` 改成 `url`（指向 CNB 的 **`latest.json`**，见下方签名约束），**不带 `--name`** 打包到 `dist-cnb` 后恢复 `nsh.json`，再把产物文件名改成 `Mend-cnb-<version>-<os>-<arch>.<ext>`（平台标识仍在末尾，`update-manifest` 能识别）。**不能传 `--name Mend.cnb`**：nsh 会把它同时用于包内可执行文件（`Mend.cnb/Mend.cnb.exe`），而更新器按运行中 app 的 `Mend.exe` 校验新包，安装时报 `the archive has no Mend.exe`；只改外部文件名、保持包内名称不变才能正常更新。CI 会断言 Windows 归档含 `Mend/Mend.exe`。**更新源会固化进 bundle 的 `nsh-updater.json`**，所以 CNB 版用户从 CNB 取整包更新。Windows 安装器同样编译两份：`Mend-<version>-setup.exe`（原版）与 `Mend-cnb-<version>-setup.exe`（CNB 版，`patch-installer.mjs` 第三参 `cnb`）。
5. **manifest**：下载全部产物，先用 `node scripts/latest-changelog-notes.mjs CHANGELOG.md dist/update-notes.md <version>` 抽出**目标版本单节**，再用 `NSH_UPDATE_KEY` 运行两次 `nsh update-manifest --notes dist/update-notes.md`，生成**两份带签名的清单**。不要把整份 CHANGELOG 直接塞进清单——旧版 app 的更新弹窗会把历史版本一起滚出来（客户端也会按版本再裁一次，双保险）。compat 放行时额外传 `--package dist/com.mend.app-<build>.nshpkg`，清单带 `package` 字段（OTA 可用）；否则不传，清单无 `package` 字段（只发整包）。node 校验脚本按 `PUBLISH_OTA` 断言 `package` 字段的有无，并校验平台包与 OTA 包 URL 形态：
   - `latest.json`（+ `.sig`）：原版归档 `Mend-<version>-*`，下载 URL 相对清单位置（GitHub updater 从该 tag 的 Release 取包）。**只发 GitHub Release，不同步到 CNB。**
   - CNB 清单：CNB 归档 `Mend-cnb-*`，加 `--base-url https://cnb.cool/smybxg/Mend/-/releases/latest/download`，所有平台包地址都是 CNB 直链。生成到独立目录后复制三份：`dist/cnb/latest.json(.sig)`（发 CNB Release，**文件名必须是 `latest.json`**）、`dist/latest-cnb.json(.sig)`（发 GitHub 存档 + 兼容已装的 0.6.9 CNB 版固化地址）。三份清单字节相同，`cmp` 断言兜底。
   归档 glob 只收 `*.zip` / `*.tar.gz`，安装器不进清单（updater 只接受 zip/tar.gz）。密钥与 `publicKey` 不匹配时 nsh 只写 json 不写 `.sig` 却退出 0，job 里有四份文件的存在性断言兜底。
6. **publish**：发布说明模板 `scripts/release-notes.md` 只有 `%{highlights}` 占位，不再有标题行；**更新简报与下载说明都分语言维护**：`scripts/release-highlights.{en,zh}.md` 与 `scripts/release-details.{en,zh}.md`，每次发版前更新这四份文件。manifest job 用 `scripts/render-release-notes.mjs <tag> <github-out> <cnb-out>` 渲染两份：GitHub 版 `dist/release-body.md`＝`## English` 英文整段在前、`## 中文` 中文整段在后（分段不混排），每段各自包含更新简报＋下载说明，`body_path` 读取；CNB 版 `dist/release-body-cnb.md`＝只有中文简报＋中文下载说明，通过 `release-body` artifact 下载后由 `sync-cnb-release.mjs` 以 `RELEASE_BODY_FILE` 写入（已有 Release 用 PATCH 更新 `body`）。用 `softprops/action-gh-release` 把两个版本的平台包、安装器、两份清单及其签名（以及 compat 放行时的 `.nshpkg`）都上传到该 tag 的 GitHub Release；`cnb-sync` 把产物 + **CNB 清单**同步到 CNB Release（CNB 上的 `latest.json` 是 CNB 清单，不是原版清单）。`icon-packs/` 下的两个完整图标包（`.json` 与 `.json.br`）也同时挂到两边的 Release，文件名固定，供设置页四个下载按钮使用（`releases/latest/download/<文件名>`）；它们不参与更新清单签名。

若已发布版本的更新说明需要纠正（例如清单里误带了整份 CHANGELOG），手动触发 `.github/workflows/patch-release-notes.yml`，填 `tag`（如 `v0.7.7`）；版本标题默认取 tag 去 `v`，与 tag 里 CHANGELOG 不一致时另填 `version`。该工作流用 CI 的 `NSH_UPDATE_KEY` 按目标版本重签原版与 CNB 清单，覆盖 GitHub / CNB Release 上的 `latest.json` + `.sig` 与 `latest-cnb.json` + `.sig`，并逐项校验远端字节、签名和 `notes` 只含一个版本标题；平台包、安装器与发布说明不动。

版本与构建号：`nsh package` 与 `nsh publish` 使用 tag 版本（去掉前缀 `v`）和 `github.run_number` 作为构建号；同一发布的整包与 OTA 包共用构建号。OTA 包是否进入清单由 compat 门禁决定（§7.1）。

**构建缓存与耗时**：`setup-rust-cache` 用 `Swatinem/rust-cache` 把 cargo registry / target 统一缓存到 `CARGO_TARGET_DIR`，并用 `shared-key`（namespace）区分 CI（dev profile）与 Release（`opt-level=z` + thin LTO）——两者混用会让最近保存的 CI 产物顶掉 Release 产物，导致每个平台第一次 `nsh package` 全量重编（实测 12~15 分钟），第二次打 CNB 变体只需十几秒。相比手写 `actions/cache` 的收益：key 自动纳入 rustc 版本与所有 `CARGO_*`/`RUST*` 环境变量（编译参数变化自动失效，不会误命中旧产物），保存阶段按依赖裁剪 registry/target，`cache-on-failure` 让失败 job 也留下部分缓存。**不传 `workspaces`**：key 不纳入 `Cargo.toml`/lock，否则每次发版 bump `mend-core`/`mend-native` 的版本号都会让 key 变化、缓存永远 miss（0.6.27 与 0.6.28 均实测 `No cache found.`）；依赖增删由 cargo 自行处理。Linux 固定 `ubuntu-24.04`（`ubuntu-latest` 已切 26.04，apt 曾卡在装 GTK 依赖近 40 分钟），安装前先用 `pkg-config` 判重，`apt-get update` 带超时重试并加 `--no-install-recommends`。manifest job 末尾运行 `scripts/prune-action-caches.mjs`，每组 namespace/OS/架构只留最近 2 份 cargo 缓存（nsh 工具链留 1 份），兼容 `actions/cache` 与 rust-cache 两种 key 格式，避免 10GB 配额被历史缓存占满；清理失败不影响发版。

**外壳版本锁定（`NSH_VERSION`）**：CI 通过 `NSH_VERSION=v0.7.2`（workflow 顶层 env，install.ps1 / install.sh 都读它）安装与本地开发、`.nsh/types`、docs 一致的 nsh。历史坑：nsh 0.7.0 外壳在**打包（非 dev）环境**下 `Tray.set` 不生效——托盘图标从未被添加（Windows `NotifyIconSettings` 注册表无该 exe 记录），dev 模式正常；0.7.1 打包版又出现任务栏图标退回通用图标，0.7.2 修好了 Windows 窗口图标。升级到新外壳版本前，必须先在本地 `nsh package` 产物上回归：托盘出现（含隐藏图标溢出区）、任务栏图标、关闭按钮行为、托盘菜单召回。

**安装器与自动更新是两条独立通道**：zip/清单服务于应用内自动更新；`Mend-<version>-setup.exe` 只是给「想装成正式应用（开始菜单、已安装应用条目）」的用户一个额外下载选项，双击即可原地升级旧安装。安装器未做 Authenticode 签名，Windows SmartScreen 会提示「未知发布者」，属已知限制。

**安装/卸载语言**：安装第一步是「选择安装语言 / Select Language」（English、简体中文），默认按 Windows 系统界面语言预选；升级安装沿用上次所选语言。卸载向导使用安装时记录的语言，与应用内语言偏好无关。便携 zip 里的 `Mend.exe` 保持固定文件名，避免自动更新与快捷方式失效；带版本号的是安装器文件名。

## 6. 手动发布（本地）

```powershell
nsh package . --target windows --app-version 0.4.1 --build 2 -o dist\windows
nsh publish . --key local\keys\release.secret --cert keys\release.cert \
  --app-version 0.4.1 --build 2 --source-map file -o dist\com.mend.app-2.nshpkg
node scripts/latest-changelog-notes.mjs CHANGELOG.md dist\update-notes.md 0.4.1
nsh update-manifest dist\windows\*.zip \
  --package dist\com.mend.app-2.nshpkg --notes dist\update-notes.md \
  --key local\keys\update.secret -o dist
```

## 7. 应用内界面

设置页“更新”区块：显示当前版本/构建号/运行时，点击“检查更新”；发现 OTA 包时显示版本、构建号与说明，提供“下载并应用代码包”；否则发现整包更新时显示版本与说明，点击“立即更新”。下载进度用进度条展示；失败显示错误。OTA 代码包运行时，版本卡如实分两行显示「外壳版本」与「正在运行代码包」（标题栏显示后者，即用户真正运行的代码版本）。

客户端有两道独立防线，避免旧宿主收到跑不起来的代码包（详见 §8）：
- **外壳落后**（`shellOutdated()`，运行的是 OTA 包且构建号高于外壳）：跳过 OTA，直接推整包，让原生层追上来。
- **跳版保护**（`isPackageSkipTooLarge()`，OTA 包构建号比当前运行代码高出超过 1）：说明用户跳过了中间的整包升级，宿主能力可能落后于新代码，跳过 OTA 走整包。相邻版本（差 1，如 0.6.16 宿主 → 0.6.17 代码包）才放行。

## 7.1 OTA 事故与兼容门禁（0.6.17 → 0.6.19）

**事故**：0.6.17 的 OTA 包从头字段看 `capabilities.network.hosts` 从 0.6.16 的 `[]` 变成四个 host，并首次引入 `?url` 资源、`fetch` 与 `fs/promises` import。nsh 的规则是：包的能力只是声明，**实际运行在宿主的授权之下**（`skills/nsh/references/tooling.md`：「A host may grant less」、`mixed.md`：「A package also runs under the host's capability grants」）；首次 import 新 NSH 模块或 capabilities 变更**必须整包重载，不能用 patch**（`tooling.md` 的「Full reload instead」）。OTA 只换代码不换外壳，0.6.16 宿主按自己的无 network 白名单授权 → 新包启动加载失败，窗口和托盘消失、只剩一个进程；用户手动装 0.6.17 整包升级宿主后恢复。

0.6.18 曾直接移除 OTA 发布作应急。0.6.19 恢复 OTA，但加了两道防线，保证「不该发 OTA 的版本不会让客户端出错」：

1. **发布门禁**（`scripts/ota-compat-check.mjs`，CI 的 `compat` job）：比对当前 HEAD 与上一版 tag 的 capabilities / `native/` / `core/` 实质源码 / 新增 NSH 模块与 `fetch` / `NSH_VERSION`。任一有变 → `ota_eligible=false` → 清单无 `package` 字段、Release 不上传 `.nshpkg`，客户端只会看到整包更新，根本拿不到跑不起来的代码包。Cargo 里本 crate 的版本号递增会被过滤，不会误判每次发版。门禁结果在本地可用 `node scripts/ota-compat-check.mjs [base-ref]` 复现。
2. **客户端防线**：即便门禁放行，用户若跳过中间的整包升级（宿主落后多版），`isPackageSkipTooLarge()` 仍会拒绝 OTA 改走整包；`shellOutdated()` 处理运行 OTA 包但外壳落后的情况。

两道防线独立：门禁防「刚好下一版引入不兼容」，客户端防「用户攒了很多版本一次升级」。缺任何一道都可能让旧宿主收到跑不起来的代码包。

## 7.2 自定义 dataDir 导致的 OTA 目录错位（0.6.26 → 0.6.28）

nsh 0.7.2 两侧读写的更新目录不是同一个：

- JS 运行时 `downloadPackage()` 把包写到 **`dataDir/updates`**；Mend 的 `dataDir` 在 0.6.23 改成 `%APPDATA%\mend`，所以包落在 `mend\updates\next.nshpkg`。
- 打包应用的启动器 `updates::launch()` 却从 **`support_dir/<app id>/updates`** 读取（`support_dir` 在 Windows 是 `%APPDATA%`），也就是 `%APPDATA%\com.mend.app\updates`。

结果是 OTA 包能下载、验签，`restartToPackage()` 也确实重启了，但启动器永远看不到包，每次启动又弹同一个更新框。0.6.27 的纯 CI 版就是一次实际事故。

修复在 `native/src/service.rs` 的 `stage_package_for_launch()`：`restartToPackage()` 前把 `dataDir/updates/next.nshpkg` 原子投递到启动器目录并删掉数据目录副本（启动器会用自己的 roots 重新验签）。隔离数据目录（headless / `MEND_DATA_DIR`）下不碰整机共享位置。弹窗「无需重新下载」提示同时要求 `packageReadyInstallTs === 0`，避免已经试装过一次还显示误导文案。启动检查也不再让续装旁路跳过空闲 3 分钟。

## 8. 注意事项

- 每次发布都要提高构建号；旧构建号的包会被拒绝（回滚保护）。
- GitHub 上 draft 或 prerelease 的 Release 不会被应用更新器读取。
- **OTA 包受 `minRuntime` 限制**：较旧运行时会拒绝需要新运行时的包；默认 `minRuntime` 为发布所用 nsh 版本（0.7.2）。这只是运行时版本下限，不代表应用构建号或 capabilities 兼容——后者靠发布门禁与客户端跳版保护保证。
- **OTA 只换代码包，不换外壳（含 Rust 原生层）**：`minRuntime` 比的是 nsh 运行时版本，不是应用构建号；`checkForPackage` 也不检查外壳版本下限。**发布门禁（§7.1）是唯一能可靠拦截 capabilities / native / 新模块变更的环节**——nsh 自身不会拒绝「包声明的能力超出宿主授权」，宿主只会少给能力，新代码启动才崩。客户端 `shellOutdated()` 与 `isPackageSkipTooLarge()` 是第二道防线。任何 OTA 相关改动后必须在打包产物上回归更新链路，不能只信本地全绿。
- 证书默认 365 天，到期前需重新 `nsh certify` 并更新 `NSH_RELEASE_CERT`。
- 若发布密钥泄露，用 `nsh revoke` 签发吊销列表并重新发布。

## 9. CNB 下载镜像

**签名文件名是 nsh 的硬约束（踩过坑）**：运行时把签名地址写死为「**清单 URL 所在目录 / latest.json.sig**」，与清单自定义文件名无关；签名只覆盖清单原始字节（前缀 `nsh-updater-manifest\0`），与文件名、host 都无关。所以：① 每个更新源目录里清单必须叫 `latest.json`，否则 app 取到的是同目录另一份清单的签名，报 `the signature does not match the app's publicKey`；② 同一目录只能有一份清单，原版与 CNB 版必须分放 GitHub / CNB 两个 host；③ 已装旧版若固化了非标准清单名（`latest-cnb.json`），修法是让该名字的内容与同目录 `latest.json` **字节一致**，共用 `latest.json.sig` 即可，无需用户重装。

GitHub 是唯一构建源；CNB（`cnb.cool/smybxg/Mend`）既是 Release 产物镜像，也为 **CNB 版安装包**提供更新源。nsh updater 是单源配置（`github` 或 `url`），没有双源竞速，不做「哪个快用哪个」。产品内提供两种下载，互不混用：

- **原版**（`Mend-*`）：`updater.github = buzzyaaa/Mend`，从 GitHub Release 的 `latest.json` 取整包更新。CNB 上镜像的原版包也保留这一配置（国内下载加速，但更新仍走 GitHub）。
- **CNB 版**（`Mend-cnb-*`）：打包时把 `updater` 改成 `url = https://cnb.cool/smybxg/Mend/-/releases/latest/download/latest.json`，固化进 bundle。从 CNB Release 的 `latest.json` 取整包更新（签名 `latest.json.sig` 配套），清单里平台包地址全为 CNB 直链，全流程不出 CNB。GitHub Release 与 CNB Release 都提供这份包。已装的 0.6.9 CNB 版固化的是旧地址 `latest-cnb.json`，CNB Release 上保留同名副本（内容与 `latest.json` 字节一致），因此也能继续收到更新，无需重装。
- **包内可执行文件名不能改**（0.6.11 踩坑）：CNB 变体只换外部文件名和 `updater.url`，包内必须是 `Mend/Mend.exe`（Windows）/ `Mend`（Linux），否则更新器按运行中的 `Mend.exe` 校验失败，报 `the archive has no Mend.exe`。0.6.11 的 CNB 包因 `--name Mend.cnb` 全部带错名，只能靠后续版本整包更新覆盖；已装的 CNB 版用户升级到修复版即可，无需重装。
- **安装器要清掉旧变体身份**（0.6.10/0.6.11 踩坑）：nsh 生成的 `.iss` 里，`AppName` / `DefaultDirName` / `UninstallDisplayName` / 快捷方式名都跟着 `name` 走，但 `AppId`（`com.mend.app`）与快捷方式的 `AppUserModelID` 是固定的。`--name Mend.cnb` 那一版因此留下 `Mend.cnb.exe`、`Mend.cnb.lnk` 和 `DisplayName=Mend.cnb` 的卸载项，而它们绑的 AUMID 与正式版相同。此后用应用内更新升到新版只换 exe 与 `nsh/`，安装器写下的那套身份不会被重写——系统里同时存在两个同 AUMID 的快捷方式时，任务栏可能挑中旧的：名字显示 `Mend.cnb`，图标按指向的 `Mend.cnb.exe` 去取（文件已被覆盖删除），于是退回通用图标。`scripts/patch-installer.mjs` 现在给 `[InstallDelete]` 追加清理（旧 exe、开始菜单/桌面/任务栏固定里的 `Mend.cnb.lnk`），覆盖安装一次即恢复 `Mend` 身份。

- **代码同步**：本地 `origin` 配双 pushurl（GitHub SSH + CNB HTTPS），`git push origin` 一次推两边。部分网络下 CNB SSH 22 端口不可达，统一走 HTTPS + 访问令牌。
- **产物同步**：`release.yml` 的 `cnb-sync` job 在 GitHub Release 发布后运行 `scripts/sync-cnb-release.mjs`，用 `CNB_TOKEN` secret 调 CNB Open API（`api.cnb.cool`）：按 tag 复用或创建 Release → 逐文件取上传地址 → PUT → 确认（`ttl=0` 永久、同名覆盖）。
- **附件直链**：`https://cnb.cool/smybxg/Mend/-/releases/download/<tag>/<filename>`；指向最新版本的固定直链是 `https://cnb.cool/smybxg/Mend/-/releases/latest/download/<filename>`（实测 302 到资产，CNB 版 updater 用的就是它）。CNB 清单用 `nsh update-manifest --base-url` 生成，里面所有下载地址都是上述固定直链；在 CNB Release 上以 `latest.json` 发布（配套 `latest.json.sig`），`latest-cnb.json` 是给旧版 app 的同内容副本。
- **不在 CNB 重复构建**：CNB 官方构建节点只有 Linux Docker；Windows/macOS 需根组织自托管 Runner。三平台构建与签名全部留在 GitHub Actions。

## 10. 更新网络与代理

更新检查与下载走 nsh 引擎的 `fetch`（ureq）。ureq 的代理只认环境变量
`HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`（`Proxy::try_from_env`），不读 Windows
「系统代理」（WinINET 注册表）——nsh 未启用 ureq 的 `win-system-proxy` feature。
因此只开「系统代理」模式的代理软件对更新器不可见，会直连 GitHub 超时
（`timeout: connect`）。

- **系统代理注入**（Windows）：`native/src/system_proxy.rs` 在 `Vault.init` 首行、
  任何 fetch 之前读一次 `HKCU\...\Internet Settings` 的
  `ProxyEnable` / `ProxyServer` / `ProxyOverride`，翻译成上述环境变量补写进进程。
  单一 `host:port` 形式同时给 HTTP/HTTPS；分协议形式只取 `http=` / `https=`；
  `ProxyOverride` 的分号换逗号作 `NO_PROXY`。**已存在的环境变量优先，不覆盖。**
- **不支持**：PAC（`AutoConfigURL`）与纯 SOCKS 代理（ureq 未开 socks feature）；
  这两类场景用代理软件的 TUN 模式，或显式设 `HTTPS_PROXY` 环境变量。
- **国内兜底**：不走代理也可从 CNB 镜像手动下载整包（§9），库数据不受影响。
