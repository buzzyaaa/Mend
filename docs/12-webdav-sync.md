# 12 · WebDAV 同步设计（数据库 + 软件设置）

> 状态：设计稿（未实现）。落地 `docs/06-backup-webdav.md` §4 的预留；实现后回写本文与 `docs/11-native-shell.md` §7 功能对照。
> 首要验证目标：坚果云（`https://dav.jianguoyun.com/dav/`，第三方应用密码）；协议层只依赖标准 WebDAV（OPTIONS / MKCOL / GET / PUT / DELETE / PROPFIND），Nextcloud / ownCloud 等标准实现应同样可用。

## 1. 目标与范围

- 同步对象：**整库快照（密文）+ 软件设置**。远端只存密文与非敏感元数据，不存明文、不存主密码。
- 触发方式：手动「立即同步」+ 自动（解锁后拉取检查、锁定/退出前推送、可选定时器）。默认离线零请求的约束不变：同步只在用户配置并启用后发生，且受 `preferences.offline` 总开关短路。
- **v1 不做条目级合并**。冲突策略是「双侧保留、显式解决」：远端快照落地为独立库文件，用户用现有「库文件自选 / 最近使用」机制切换比对（`docs/11` §4.1）。
- 不做：WebDAV 之外的同步后端、端到端多设备实时推送、服务端锁依赖（坚果云对 LOCK / If-Match 的支持未验证，见 §9）。

## 2. 证据基线（当前代码事实）

| 事实 | 位置 |
| --- | --- |
| 预留 `WebdavConfig`（`app_password_encrypted` 落 meta）+ `VaultSync` trait + `DisabledSync` | `core/src/sync.rs:14-57` |
| `.mendbak` 容器：`export` 需要 **KEK** + salt + KDF | `core/src/backup.rs:24-56` |
| 会话只保留 `dek + kdf`，**KEK 解锁后即丢弃**；免密解锁路径只有 DEK、根本没有 KEK | `core/src/session.rs:13-17`、`native/src/service.rs`（`unlock_with_device_key` 分支） |
| `encrypt_field / decrypt_field`（XChaCha20-Poly1305 + AAD）、`derive_kek` | `core/src/crypto.rs:89,162,183` |
| meta 为 key-value 表，`SCHEMA_VERSION = 6`，salt 存 meta `"salt"` | `core/src/db.rs:19,306-325`、`core/src/vault.rs:13` |
| `journal_mode = DELETE`（无 WAL 侧文件，库是单文件） | `core/src/db.rs:152` |
| 软件设置双轨：`Settings` DTO 落 meta（language/theme/autoLock/updateDays）；设备级偏好在数据目录 `preferences.json` | `native/src/service.rs:1733-1760,1222-1238`、`lib/preferences.ts` |
| 原生已有 ureq 3 + 系统代理注入 + 超时模板 | `native/Cargo.toml:27`、`native/src/icons.rs:181-191`、`native/src/system_proxy.rs` |
| `capabilities.network.hosts` 白名单只约束 TSX 侧 fetch；原生 ureq 可直达任意站点（站点图标先例） | `nsh.json:20-22`、`docs/11` §5.1 |
| 库内 `title/url` 为非敏感摘要**明文**存储；加密范围是账号/密码/邮箱/手机/备注/预设值 | `AGENTS.md` §3.1、`native/src/dto.rs`（EntrySummary） |
| rusqlite 仅 `bundled` feature（无 `backup` feature） | `core/Cargo.toml:17` |
| OTA 门禁：native 变更的版次只发整包 | `docs/10-release-update.md` §7.1 |

坚果云官方口径：应用密码在「账户信息 → 安全选项 → 第三方应用管理」生成；免费版 **600 次请求 / 30 分钟**（付费 1500），单文件上传 ≤500MB，免费流量约 1GB 上行 / 3GB 下行每月。**If-Match / ETag / LOCK 支持情况：unknown，M1 实测**（§9）。

## 3. 快照格式：新增 `MENDSN01`（DEK 加密），不复用 `.mendbak`

### 3.1 候选取舍

| 候选 | 机制 | 决定性拒绝证据 |
| --- | --- | --- |
| A. 直接上传库文件 | 零新格式 | `title/url` 明文在库里（§2），上传即把整份站点清单交给网盘，违反 `docs/06` §4.3「远端只存密文」，与禁第三方图标服务同理 |
| B. 复用 `.mendbak`（KEK 加密） | 复用已测试格式 | `backup::export` 需要 KEK，而会话只留 DEK；**免密解锁（device key）路径根本没有 KEK**，该路径下无法产出快照。若改为会话保留 KEK，则免密路径仍无解，且改主密码要同步维护 KEK/salt，扩大密钥驻留面 |
| **C. 新容器 `MENDSN01`（DEK 加密，头部携带解包材料）** | 只需 DEK，两条解锁路径都可用 | **采用**。头部带 salt/KDF/`dek_wrapped`（与库内 meta 同值，不新增暴露面），任何设备凭主密码即可独立解开 |

### 3.2 二进制布局

| 偏移 | 长度 | 内容 |
| --- | --- | --- |
| 0 | 8 | 魔数 `MENDSN01` |
| 8 | 16 | salt（来自 meta） |
| 24 | 12 | Argon2id `memory_kib / iterations / parallelism`（u32 LE ×3） |
| 36 | 4 | `dek_wrapped` 字节长度 N（u32 LE） |
| 40 | N | `dek_wrapped`（base64 字符串，来自 meta，KEK 包裹的 DEK） |
| 40+N | 24 | XChaCha20-Poly1305 nonce |
| 64+N | 余下 | 整库快照密文（AAD = `mend:sync:v1`） |

- 加密密钥 = 会话 DEK；快照字节来自 **`VACUUM INTO` 临时文件**（rusqlite bundled 自带，无需新增 `backup` feature；连接保持打开、引擎线程外执行），读字节后删临时文件。`journal_mode=DELETE` 保证无 WAL 侧文件，但热拷贝仍必须走 VACUUM INTO 而不是直接读库文件。
- 解开流程（任意设备）：读头部 → 主密码 + salt/KDF 派生 KEK → 解包 `dek_wrapped` 得 DEK → AEAD 解密整库 → 临时文件校验（SQLite 头、meta 可读、DEK 可解包）→ 替换。
- 改主密码只换 `dek_wrapped`（DEK 不变），旧快照仍可用**旧主密码**解开——与 `.mendbak` 语义一致，UI 需提示。
- 落点：`core/src/snapshot.rs`（或 `backup.rs` 旁新模块），纯函数 `export_snapshot / import_snapshot`，与 `backup.rs` 同款单测（roundtrip / 错密码 / 篡改 / 非快照文件）。

## 4. 软件设置同步

现状是双轨（§2）：meta 里的 `Settings` + 数据目录 `preferences.json`。方案：

1. **同步载体 = 库内 meta 新键 `synced_prefs`**：`encrypt_field(dek, "mend:synced_prefs:v1", json)`。设置随快照一起走，**不需要第二个远端文件**，拷库文件也自带设置。
2. **白名单同步**（用户语义的"软件设置"）：`theme`、`language`、`autoLockMinutes`、`siteIcons`、`visibleColumns`、`updateCheckIntervalDays`。
3. **明确不同步**（设备/进程本地）：`offline`（把 true 同步过去会远程关掉别的设备的同步与更新）、`recentVaults`、`autoStart`、`closeMinimizeToTray`/`trayChoiceMade`、`layoutScale`（屏幕相关）、更新节流时间戳、`deviceId`。WebDAV 凭据本身在 meta（§5），随快照自然到达其他设备——同一信任域，属预期。
4. 写入时机：白名单偏好变更时（`lib/preferences.ts` 的 `updatePreferences` 收口处）在解锁态写 `synced_prefs`；推送快照前再兜底写一次。
5. 应用时机：**拉取恢复并重新解锁后**，把 `synced_prefs` 经 `sanitize` 白名单合并进本地 `preferences.json`（只覆盖白名单键）。解锁前的主题/语言仍读本地 `preferences.json` 缓存，boot 流程不变。
6. 冲突：设置整体 last-writer-wins（随快照 rev 走），无独立合并；风险低、可接受。
7. 兼容：旧版 `get_settings/save_settings` 的 meta 键保留不动；`synced_prefs` 是新增键，旧版本读到直接忽略（meta 是 key-value，**schema 保持 v6，无迁移**）。

## 5. 配置与身份

- `WebdavConfig` 沿用预留结构（`core/src/sync.rs`），落 meta：`base_url / username / remote_path` 明文（非敏感），`app_password` 用 `encrypt_field(dek, "mend:webdav:password:v1", …)` 加密；`enabled` 变为真实开关。读取/使用只在解锁态；明文密码用后 `Zeroizing`。
- **`vault_id`**：meta 新键，首次启用同步时生成 UUID。随库文件拷贝传播 → 同一座库的多份拷贝共享同一远端目录（预期行为）；「新建库」自然得到新 id。
- **`device_id`**：数据目录 `preferences.json` 新键（随机 UUID，非敏感，不参与同步），用于快照命名与冲突归因。
- URL 校验：仅 `https://`（测试豁免 `http://localhost` 需显式 dev 开关，不进 release）；拒绝把凭据拼进 URL；日志不记密码、不记带凭据的 URL、不记库内容。

## 6. 远端布局与同步协议

### 6.1 布局

```text
<remote_path>/<vault_id>/
  manifest.json                        # 非敏感：{v:1, rev, device_id, snapshot, sha256, base_rev, schema, app_version, pushed_at}
  vault-<rev>-<device8>.mendsn         # 带 rev 与设备前缀的快照名，永不互相覆盖
  …                                    # 保留最近 N=5 份快照，推送成功后清理更旧的
```

### 6.2 推送（push）

1. `VACUUM INTO` → 快照字节 → 计算 sha256；与 meta `last_push_hash` 相同且远端 manifest.rev == 本地 `base_rev` → 无变更，跳过。
2. GET manifest：若 `remote.rev > base_rev` 且 `device_id ≠ 本机` → **远端领先，中止推送**，转拉取/冲突流程（§6.4）。
3. `rev = max(remote.rev, base_rev) + 1`；PUT `vault-<rev>-<device8>.mendsn`（新名字，不覆盖任何已有文件）。
4. PUT manifest（若服务器支持 ETag 则带 `If-Match`；不支持则裸 PUT，见 §6.5）。
5. **写后回读**：GET manifest 校验 `rev/device_id/sha256` 是否仍是自己 → 是则写回 meta `base_rev/last_push_hash/last_sync_ts`；不是则立即标记冲突（不等下次拉取）。

### 6.3 拉取（pull）

1. GET manifest；`rev == base_rev` → 已同步。
2. `remote.base_rev == 本地 base_rev` 且本地自上次推送后无变更（当前快照 hash == `last_push_hash`）→ **快进**：下载快照 → 校验 sha256 → `import_snapshot` → 临时文件开库校验 → 现库改名 `mend.db.bak-<毫秒时间戳>` 留底 → 替换 → 清会话（锁定）→ UI 重走 `boot()`，用户用快照的主密码重新解锁 → 合并 `synced_prefs`（§4）。免密 key 因 salt/DEK 校验失配自动作废的既有机制兜底。
3. 其余情况（双方都改过）→ **冲突**：下载远端快照解成独立库文件 `mend-conflict-<时间戳>.db`（放当前库同目录），**不动现有库**；UI 横幅提示，用户经现有 `switchVault` / 最近列表切换比对，自行决定保留哪座或手工搬运条目。

### 6.4 冲突语义（诚实边界）

标准 WebDAV 没有原子 CAS；坚果云 If-Match 支持 unknown。本协议**不承诺线性一致**，承诺的是：
- 快照文件按 rev+device 命名，**任何一方的数据都不会被覆盖丢失**（保留 N 份 + 本地 `.bak` 留底）；
- 冲突可被检测（push 后回读 + pull 时 rev/base_rev/hash 三方比对），检测后**不静默覆盖**，交用户显式解决；
- 恢复 oracle：冲突解决后，用户选定的库能解锁、条目数与所选快照一致，`base_rev` 对齐 manifest。

### 6.5 失败窗口与恢复

| 窗口 | 后果 | 检测 / 恢复 |
| --- | --- | --- |
| PUT 快照成功但响应丢失 | 远端多半文件、manifest 未动 | 重试 PUT 同名同字节幂等；manifest 仍指旧 rev，远端一致；孤儿快照由保留策略清理 |
| 快照 PUT 与 manifest PUT 之间崩溃 | manifest 指旧快照 | 远端整体仍在旧 rev（一致）；下次 push 重新计算 rev，同名孤儿只可能是本机自己的，覆盖安全 |
| 两设备并发 push（无 CAS） | manifest last-writer-wins，但两份快照都在 | 输家 push 后回读发现 device/hash 不符 → 立即标冲突；双方数据都可从远端快照恢复 |
| pull 替换中途崩溃 | 现库已改名/未替换 | 沿用 `.mendbak` 恢复的「任何一步失败不动现库」次序；`.bak-<ts>` 留底可手工回退 |
| 主密码已在另一设备修改 | 本地旧密码解不开新快照 | 快进恢复后强制重新解锁；UI 文案提示「用最新主密码」；device key 自动作废机制已存在 |
| 回滚到旧版本 | 旧版不认识 `synced_prefs`/sync meta 键 | key-value 追加键，旧版忽略；远端文件惰性存在；禁用同步 = 停止请求，本地状态不变 |

### 6.6 触发与频控

- 手动：设置页「立即同步」（push+pull 一次完成）。
- 自动：解锁后延迟数秒拉取检查；**锁定/退出前**若库有变更先 push 再清会话（顺序不能反，清了会话就没有 DEK）；可选定时器（默认关，开启后间隔 ≥15 分钟，待校准）。
- 预算：一次完整同步 ≈ 4–6 个请求；坚果云免费 600 次/30 分钟，即使 15 分钟一轮也只用掉零头。429/503 按指数退避重试（上限 3 次），失败不阻塞锁定/退出（push 失败只记状态，下次再试）。
- `preferences.offline = true` → 所有同步入口短路，一次请求不发（与图标/更新同口径）。

## 7. 实现切片（模块落点）

1. **core**（GUI 无关，全部可单测）
   - `snapshot.rs`：`MENDSN01` export/import（§3）。
   - `sync.rs`：`WebdavConfig` 启用；新增 `Manifest` 结构 + 纯函数决策器 `plan_push(local, remote) / plan_pull(local, remote)`（输入 rev/base_rev/hash/device，输出 Skip/FastForward/Conflict/Push），冲突真值表单测。
   - `vault.rs`/`db.rs`：meta 键 `vault_id / sync_config / synced_prefs / base_rev / last_push_hash / last_sync_ts` 读写助手。
2. **native**
   - `webdav.rs`：ureq 客户端（复用 `icons.rs:181` 的 agent 模板 + `system_proxy`），OPTIONS/PROPFIND 测连接、MKCOL 建目录、GET/PUT/DELETE；超时、重试、错误映射 `sync_auth|sync_network|sync_remote|sync_conflict|…`。
   - `service.rs`：编排 `sync_test / sync_push / sync_pull / sync_now`；快照导出（VACUUM INTO + AEAD）与网络段全部走 `nsh_core::prelude::blocking`。
   - `api.rs`：新增导出均为 **`async fn`（阻塞 I/O），只返回数据，不写 signal**；TSX 在 await 续体（引擎线程）更新状态——遵守 `docs/11` §5 两条红线。同步导出内不调 ambient 服务，路径只读 `Backend.data_dir`。
   - **capabilities 无需改动**：网络走原生 ureq（站点图标先例）；不新增 TSX 侧 fetch，也不新增本地文件授权根（快照临时文件在数据目录内由 native 直接读写，不经 nsh fs API）。
3. **TSX**
   - `lib/sync.ts`：状态机（idle/testing/syncing/conflict/error）+ 触发器（解锁后/锁定前/定时）。
   - 设置页新卡片「云同步 (WebDAV)」：服务器/账号/应用密码/远端路径 + 测连接 + 启用开关 + 立即同步 + 上次同步状态 + 冲突横幅（入口跳「数据库文件」卡）。
   - `locales/en.json`、`zh-CN.json` 全量文案；`lib/errors.ts` 新增 sync_* 映射。
4. **发布**：native 变更 → 按 `docs/10` §7.1 门禁该版次**只发整包**；版本号三处同步（nsh.json / package.json / core Cargo.toml，native Cargo.toml 同步）。

## 8. 测试与验收

- **core 单测**（`cargo test --manifest-path core\Cargo.toml`）：快照 roundtrip/错密码/篡改/截断；`plan_push/plan_pull` 真值表（同 rev、远端领先、本地领先、双改、hash 失配）——能推翻「冲突被静默覆盖」「无变更也重复推送」两类错误机制。
- **native 集成测试**：dev 依赖起本地 mock WebDAV（std TcpListener 足够：GET/PUT/DELETE/MKCOL/404/401/503），覆盖 §6.5 每个失败窗口（响应丢失用「PUT 成功但断连」模拟；并发 push 用两个 Backend 实例交替写）；`MEND_DATA_DIR` 隔离测试库。
- **坚果云真机清单（M1 必做，结果回写本文）**：
  1. 应用密码 + Basic Auth 测连接；错误密码 → 401 映射 `sync_auth`。
  2. **探测 If-Match/ETag、LOCK、Depth、MKCOL 多级、PUT 覆盖、中文/空格路径、302 行为**——If-Match 支持与否决定 §6.2 第 4 步走哪条分支（协议两条分支都已定义，不阻塞设计）。
  3. 双设备（正式包 + `MEND_DATA_DIR` 隔离实例）真实推拉：快进、双改冲突、改主密码后恢复、`.bak` 留底回退。
- **UI headless**（`nsh test .`）：设置卡渲染、测连接错误文案、offline 短路零请求、冲突横幅出现与跳转。
- 验收口径：真实数据目录 + 真实坚果云各跑通一遍 push/pull/冲突/恢复；`nsh check .`、`nsh test .` 全绿。

## 9. 开放决定（unknown，不阻塞 M1）

| 项 | 现状 | 判别动作 |
| --- | --- | --- |
| 坚果云 If-Match/ETag/LOCK 支持 | unknown | M1 真机探测；不支持则走「写后回读」分支（已设计） |
| 自动同步默认间隔 | 待校准 | 真机记录每轮请求数与 429 频率后定 |
| 快照体积（site_icons 缓存随库增长） | 待测量 | v1 全量包含；若超阈值再评估快照前 `prune_site_icons`（图标可重抓，属可再生数据） |
| 手机端后台同步 | 非目标 | 依赖宿主生命周期，桌面验证后再议 |

## 10. 里程碑

1. **M1 连接层**：`webdav.rs` + 设置卡 + 测连接 + 坚果云探测清单回写。验收：真机测连接成功/401 文案正确。
2. **M2 手动推拉**：`MENDSN01` + manifest + push/pull + 快进恢复 + `.bak` 留底。验收：双实例快进同步、条目数一致、错主密码被拒。
3. **M3 冲突与自动**：决策器全分支 + 冲突横幅 + 解锁后/锁定前触发 + 定时器 + offline 短路。验收：双改冲突双侧数据可恢复；锁定前 push 顺序正确。
4. **M4 设置同步**：`synced_prefs` 写入/合并 + 白名单回归。验收：A 设备改主题/语言/自动锁定，B 设备拉取解锁后生效；`offline/recentVaults/autoStart` 不被覆盖。