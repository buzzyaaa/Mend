//! The vault service behind the TSX UI.
//!
//! One process-wide SQLite connection and one in-memory session DEK. Every
//! call is serialized by a mutex; expensive work (Argon2, whole-database
//! reads/writes) runs on the nsh blocking thread pool through `blocking`, so
//! the engine thread keeps drawing while a key is derived. Only the cheap part
//! (reading `meta`, writing what was prepared) touches the connection on the
//! engine thread. The domain rules and the on-disk formats live in `mend-core`
//! unchanged.

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{
    engine::general_purpose::{STANDARD as B64, URL_SAFE as B64_URL},
    Engine,
};
use mend_core::{
    backup,
    crypto::DEK_LEN,
    db,
    db::{Connection, EntryRowEnc, PresetRowEnc},
    entries, generator, presets,
    session::Session,
    vault,
};
use nsh_core::{
    file_dialog::{FileFilter, OpenDialog, SaveDialog},
    prelude::{blocking, data_dir, open_path, pick_paths, pick_save_path, reveal_path},
};
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

use crate::icons;
use crate::dto::{
    BackupInfo, Category, CategoryInput, EntryInput, EntrySummary, EntryView, GeneratorOptions,
    IconFetchReport, ListFilter, Preset, PresetInput, RestoreInfo, Settings, VaultStatus,
};
use crate::error::{coded, domain};

const SETTING_LANGUAGE: &str = "ui.language";
const SETTING_THEME: &str = "ui.theme";
const SETTING_AUTO_LOCK: &str = "ui.auto_lock_minutes";
const SETTING_UPDATE_DAYS: &str = "ui.update_check_interval_days";
const SETTING_LAST_UPDATE: &str = "ui.last_update_check_ts";
const SQLITE_MAGIC: &[u8] = b"SQLite format 3\0";

/// 免主密码解锁的密钥文件名前缀（实际文件名带库路径哈希，见 `device_key_path`）。
const DEVICE_KEY_FILE: &str = "device-unlock.key";
/// UI 偏好（语言/主题/自动锁定/列宽），非敏感，解锁前就要读。
const PREFERENCES_FILE: &str = "preferences.json";
/// 指向「当前使用的库文件」的指针（非敏感，只存一个绝对路径）。
///
/// 用户可以把库文件放到任意位置（自己的 U 盘、同步盘、任意目录）并随时切换。
/// 应用本身总得有个固定的地方记住选了哪个文件，这就是那个锚点；删除它即
/// 回到数据目录里的默认 `mend.db`。
const LOCATION_FILE: &str = "vault-location.json";
/// 上次备份的位置（只存一个绝对路径，作用同库文件指针）。
const BACKUP_LOCATION_FILE: &str = "backup-location.json";
/// 备份压缩包内部文件名：清单不加密（只有格式信息），库与配置各自加密。
const BACKUP_MANIFEST_FILE: &str = "manifest.json";
const BACKUP_VAULT_FILE: &str = "vault.mendbak";
const BACKUP_CONFIG_FILE: &str = "config.mendbak";
const BACKUP_FORMAT: u32 = 1;

struct Backend {
    data_dir: PathBuf,
    db_path: PathBuf,
    conn: Option<Connection>,
    session: Option<Session>,
}

impl Default for Backend {
    fn default() -> Self {
        Self {
            data_dir: PathBuf::new(),
            db_path: PathBuf::new(),
            conn: None,
            session: None,
        }
    }
}

static BACKEND: OnceLock<Mutex<Backend>> = OnceLock::new();

fn backend() -> Result<MutexGuard<'static, Backend>, String> {
    BACKEND
        .get_or_init(|| Mutex::new(Backend::default()))
        .lock()
        .map_err(|_| coded("vault", "本地库状态锁已损坏，请重启应用"))
}

/// 便携模式：可执行文件同目录存在 `data/` 时，应用数据就放那里。
///
/// 只认「目录已存在」，不自动创建——安装版的可执行文件在 Program Files 下，
/// 那里没有也不会有 `data/`，仍走宿主数据目录；解压即用的便携包附带 `data/`，
/// 于是库、偏好、密钥、日志、图标包全部跟着应用目录走，拷走整个文件夹就是拷走
/// 全部数据。`MEND_DATA_DIR` 显式覆盖时优先于便携目录（测试/调试说了算）。
fn portable_data_dir() -> Option<PathBuf> {
    portable_data_dir_from(std::env::current_exe().ok()?.parent()?)
}

/// 纯函数版，便于单测：给定可执行文件所在目录，data/ 已存在就返回它。
fn portable_data_dir_from(exe_dir: &Path) -> Option<PathBuf> {
    let dir = native_path(&exe_dir.join("data"));
    dir.is_dir().then_some(dir)
}

/// Resolve the app data directory. `nsh` 按 `nsh.json` 的 `dataDir` 给出目录，
/// Windows 上是 `%APPDATA%\mend`。旧 Tauri 目录 `%APPDATA%\com.mend.app` 里的
/// 库由 `migrate_legacy_data_dir` 在启动时一次性迁入。
///
/// 不在这里处理 `MEND_DATA_DIR`：显式参数（单测直接调 `init_sync`）必须说到做到。
/// 开发/调试的目录覆盖由 `init`（应用唯一入口）先取 `env_data_dir_override()`，
/// 详见 `env_data_dir_override` 的注释。便携目录同样只在 `init` 里判断。
fn resolve_data_dir(provided: Option<String>) -> Result<PathBuf, String> {
    if let Some(dir) = provided
        .as_deref()
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
    {
        return Ok(native_path(&PathBuf::from(dir)));
    }
    if let Some(dir) = data_dir() {
        return Ok(native_path(&dir));
    }
    Err(coded(
        "vault",
        "无法定位应用数据目录：当前平台没有为用户文件提供目录",
    ))
}

/// 当前进程是否运行在「隔离数据目录」下（开发/调试 `MEND_DATA_DIR`，或便携模式）。
///
/// 凡是**落在整机共享位置**的副作用（开机自启的登录项、OTA 投递到
/// `com.mend.app/updates` 之类）都要先问这一句：开发宿主不能改正式版的状态，
/// 便携版也不该往整机写东西。库文件、偏好、更新状态本身已跟着数据目录走，
/// 不需要额外判断。
pub fn isolated() -> bool {
    env_data_dir_override().is_some() || portable_data_dir().is_some()
}

/// 开发者/测试用的数据目录覆盖：`MEND_DATA_DIR`（测试与调试约定）或历史别名
/// `MEND_DEV_DATA_DIR`，任一个非空即视为「显式指定」。
///
/// 为什么要在 `init` 里先看它：正式包里 `process.dataDir` 已按 `nsh.json` 的
/// `dataDir` 指向 `%APPDATA%\mend`（`storage.json` / 日志 / 更新缓存也跟着走），
/// 但 `nsh dev` 宿主仍按应用 id 给 `%APPDATA%\com.mend.app`。先采信宿主目录
/// 就等于让开发窗口读写正式库，`MEND_DATA_DIR` 也就只在 headless 时才有机会生效。
fn env_data_dir_override() -> Option<PathBuf> {
    ["MEND_DATA_DIR", "MEND_DEV_DATA_DIR"]
        .iter()
        .find_map(|name| {
            std::env::var_os(name)
                .filter(|dir| !dir.is_empty())
                .map(|dir| native_path(&PathBuf::from(dir)))
        })
}

/// Make sure the data directory and the database file can actually be written
/// to before SQLite is asked to open them.
///
/// SQLite reports a read-only directory / read-only file as
/// `attempt to write a readonly database` or `unable to open database file`,
/// which hides the real cause. This happens on Windows when the app runs with
/// a lower mandatory integrity level than its data directory (for example an
/// executable unpacked into a folder carrying a `Low Mandatory Level` label):
/// the process may read the vault but Windows denies every write to the
/// medium-integrity `%APPDATA%` folder. Probing up front turns that into a
/// dedicated `db_readonly` error with an actionable message and the path.
fn ensure_writable_data_dir(dir: &Path, db_path: &Path) -> Result<(), String> {
    let probe = dir.join(format!(".mend-write-probe-{}", Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
        }
        Err(err) => {
            return Err(coded(
                "db_readonly",
                format!("数据目录不可写 ({err}): {}", dir.display()),
            ));
        }
    }

    // An existing vault must be writable too (a read-only file attribute or a
    // restrictive ACL is otherwise only discovered during the first write).
    if db_path.exists() {
        if let Err(err) = fs::OpenOptions::new().read(true).write(true).open(db_path) {
            return Err(coded(
                "db_readonly",
                format!("数据库文件不可写 ({err}): {}", db_path.display()),
            ));
        }
    }
    Ok(())
}

/// 依次尝试的数据目录列表。第一个是 nsh 提供 / 配置的目录（正式包 Windows 上
/// 是 `%APPDATA%\mend`）；其余是逐步“兜底”的位置。每个目录在使用前都会
/// 用 `prepare_dir` 实际探测是否可写，因此当前进程写不了某个目录（例如
/// `%APPDATA%` 带着限制性 ACL，或 `nsh dev` 宿主以 Low 完整性级别运行、无法写
/// 入任何 Medium 级别的用户目录）时会被直接跳过，而不是让整个启动失败。
///
/// 兜底顺序（dev 场景下最关键的是 `LocalLow`，它是 Low 完整性进程唯一能稳定
/// 写入的位置）：
///   1. nsh 数据目录（发布版可写，直接用）
///   2. `LocalLow\\com.mend.app` —— Low 完整性 dev 宿主的可写目录
///   3. `%LOCALAPPDATA%\\com.mend.app`
///   4. `%USERPROFILE%\\.mend`
///   5. `%TEMP%\\com.mend.app`
///
/// 例外：`primary` 就是环境变量显式指定的目录时（`explicit`）**只认那一个**，
/// 不再兜底。否则开发机上一旦指定目录不可写，就会静默落到 `LocalLow\com.mend.app`
/// 之类的位置——那里往往留着正式库的旧副本和指向它的 `vault-location.json`，
/// 「隔离库」反而变成另一座正式库的副本。显式指定就该失败得响亮。
fn candidate_data_dirs(primary: &Path, explicit: bool) -> Vec<PathBuf> {
    if explicit {
        return vec![primary.to_path_buf()];
    }
    let mut dirs: Vec<PathBuf> = vec![primary.to_path_buf()];
    let mut push = |candidate: Option<PathBuf>| {
        if let Some(candidate) = candidate {
            if !dirs.iter().any(|existing| existing == &candidate) {
                dirs.push(candidate);
            }
        }
    };
    // Low 完整性 dev 宿主的兜底：Windows 为低完整性进程预留的可写目录。
    push(local_low_dir());
    if let Some(value) = std::env::var_os("LOCALAPPDATA").filter(|value| !value.is_empty()) {
        push(Some(Path::new(&value).join("com.mend.app")));
    }
    if let Some(value) = std::env::var_os("USERPROFILE").filter(|value| !value.is_empty()) {
        push(Some(Path::new(&value).join(".mend")));
    }
    if let Some(value) = std::env::var_os("TEMP").filter(|value| !value.is_empty()) {
        push(Some(Path::new(&value).join("com.mend.app")));
    }
    dirs
}

/// 确保 `dir` 存在且真正可写，然后再交给 SQLite 打开。`prepare_dir` 比裸
/// `create_dir_all` 更稳：对于“已存在但当前进程无法重新创建”的目录，错误由内部
/// 的写探针（而非 `create_dir_all`）报出，从而让候选链能继续往下试。
fn prepare_dir(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        if let Err(err) = fs::create_dir_all(dir) {
            return Err(format!("无法创建目录 ({err}): {}", dir.display()));
        }
    }
    ensure_writable_data_dir(dir, &db::db_file_path(dir))
}

/// 尽力把 `src` 里已有的保险库复制到 `dst`：当配置的数据目录不可写、我们回退到
/// 另一个位置时调用，避免用户丢失已有条目。复制失败一律忽略——新目录照样能打开，
/// 必要时用户可以用 `.mendbak` 备份恢复。
fn migrate_vault(src: &Path, dst: &Path) {
    let src_db = src.join("mend.db");
    if !src_db.exists() {
        return;
    }
    let dst_db = dst.join("mend.db");
    if dst_db.exists() {
        return;
    }
    let _ = fs::copy(&src_db, &dst_db);
    if let Ok(entries) = fs::read_dir(src) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("mendbak") {
                let dst_file = dst.join(entry.file_name());
                if !dst_file.exists() {
                    let _ = fs::copy(&path, &dst_file);
                }
            }
        }
    }
}

/// 旧版数据目录：由 nsh 的应用 id（`com.mend.app`）决定。0.6.23 起 nsh.json
/// 用 `dataDir` 把目录改名为 `mend`，但老用户的库还在这些目录里，首次启动要
/// 连库带偏好、设备密钥、图标包一起搬过去。
fn legacy_data_dir() -> Option<PathBuf> {
    let non_empty = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
    if cfg!(windows) {
        non_empty("APPDATA").map(|value| PathBuf::from(value).join("com.mend.app"))
    } else if cfg!(target_os = "macos") {
        non_empty("HOME").map(|value| {
            PathBuf::from(value)
                .join("Library")
                .join("Application Support")
                .join("com.mend.app")
        })
    } else {
        non_empty("XDG_DATA_HOME")
            .or_else(|| {
                non_empty("HOME")
                    .map(|value| PathBuf::from(value).join(".local/share").into_os_string())
            })
            .map(|value| PathBuf::from(value).join("com.mend.app"))
    }
}

/// 递归复制 `src` 到 `dst`，不覆盖 `dst` 中已有的文件（宿主可能已经写好
/// `storage.json` / 日志）。任何单个文件失败都跳过，不阻断启动。
fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let target = dst.join(entry.file_name());
        if target.exists() {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            let _ = fs::copy(entry.path(), &target);
        }
    }
    Ok(())
}

/// 从旧目录（`%APPDATA%\com.mend.app` 等）一次性迁移到 nsh.json `dataDir`
/// 指定的新目录。只在新目录还没有库、旧目录里有库时动手；失败不阻断启动，
/// 用户可以手动复制旧目录或用备份恢复。
fn migrate_legacy_data_dir(new_dir: &Path) {
    if let Some(old_dir) = legacy_data_dir() {
        migrate_legacy_data_dir_from(&old_dir, new_dir);
    }
}

/// 具体迁移动作，单独抽出便于用临时目录测试（不碰真实用户数据）。
fn migrate_legacy_data_dir_from(old_dir: &Path, new_dir: &Path) {
    if old_dir == new_dir || !old_dir.join("mend.db").exists() || new_dir.join("mend.db").exists() {
        return;
    }
    let _ = copy_tree(old_dir, new_dir);
    // 用户自选的库文件可能就在旧目录里（vault-location.json 存的是绝对路径）。
    // 文件已经复制过去了，把指针也改成新目录，旧目录才可能彻底弃用。
    let mut vault_paths: Vec<PathBuf> = Vec::new();
    if let Some(path) = read_located_vault(old_dir) {
        if let Ok(relative) = path.strip_prefix(old_dir) {
            if !relative.as_os_str().is_empty() {
                let relocated = new_dir.join(relative);
                if relocated.exists() {
                    let _ = write_located_vault(new_dir, &relocated);
                }
                vault_paths.push(path);
            }
        }
    }
    vault_paths.push(old_dir.join("mend.db"));
    relocate_recent_vaults(old_dir, new_dir, &mut vault_paths);
    relocate_device_keys(old_dir, new_dir, &vault_paths);
}

/// 偏好里的「最近使用的库」同样存绝对路径，旧目录里的路径要跟着搬迁。
fn relocate_recent_vaults(old_dir: &Path, new_dir: &Path, vault_paths: &mut Vec<PathBuf>) {
    let path = new_dir.join("preferences.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let Some(recent) = value.get_mut("recentVaults").and_then(|v| v.as_array_mut()) else {
        return;
    };
    let mut changed = false;
    for item in recent.iter_mut() {
        let Some(text) = item.as_str() else {
            continue;
        };
        let old_path = PathBuf::from(text);
        let Ok(relative) = old_path.strip_prefix(old_dir) else {
            continue;
        };
        let new_path = new_dir.join(relative);
        if !new_path.exists() {
            continue;
        }
        vault_paths.push(old_path);
        *item = serde_json::Value::String(new_path.display().to_string());
        changed = true;
    }
    if changed {
        if let Ok(updated) = serde_json::to_string(&value) {
            let _ = fs::write(&path, updated);
        }
    }
}

/// 设备解锁密钥的文件名是库文件绝对路径的哈希（`device_key_path`）。库文件
/// 搬到新目录后路径变了，密钥文件必须跟着改名，否则免主密码解锁会静默失效。
fn relocate_device_keys(old_dir: &Path, new_dir: &Path, vault_paths: &[PathBuf]) {
    for old_path in vault_paths {
        let Ok(relative) = old_path.strip_prefix(old_dir) else {
            continue;
        };
        if relative.as_os_str().is_empty() {
            continue;
        }
        let new_path = new_dir.join(relative);
        let old_hash = fnv1a64(&old_path.display().to_string().to_lowercase());
        let new_hash = fnv1a64(&new_path.display().to_string().to_lowercase());
        if old_hash == new_hash {
            continue;
        }
        let from = new_dir.join(format!("device-unlock-{old_hash:016x}.key"));
        let to = new_dir.join(format!("device-unlock-{new_hash:016x}.key"));
        if from.exists() && !to.exists() {
            let _ = fs::rename(from, to);
        }
    }
}

// ---------------------------------------------------------------------------
// 库文件位置：用户可以在设置或解锁页自选一个 .menddb 文件
// ---------------------------------------------------------------------------
//
// 设计取舍：**库文件本身就是完整的保险库**——主密码校验所需的 salt / Argon2
// 参数 / 被包裹的 DEK 全在库文件里，所以「记住主密码」这件事不需要额外的
// 账户体系。用户要做的只是选中一个文件，应用把绝对路径写进数据目录的
// `vault-location.json`，之后所有读写都走这个文件；用户可以自己拷贝它、
// 换台机器带着走，或者同时维护多个库（工作 / 个人）随时切换。
//
// 切换 = 关掉当前连接 + 清会话密钥（等价于锁定）+ 用新路径重新打开。
// 新文件不存在时它就是一座空库，UI 会走「首次设置主密码」的流程。

fn location_path(data_dir: &Path) -> PathBuf {
    data_dir.join(LOCATION_FILE)
}

/// 读取用户选定的库文件路径；没有选过（或文件损坏）时为 `None`。
fn read_located_vault(data_dir: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(location_path(data_dir)).ok()?;
    let value: serde_json::Value = serde_json::from_str(raw.trim()).ok()?;
    let path = value.get("path")?.as_str()?.trim().to_string();
    if path.is_empty() {
        return None;
    }
    Some(native_path(&PathBuf::from(path)))
}

fn write_located_vault(data_dir: &Path, path: &Path) -> Result<(), String> {
    let body = serde_json::json!({
        "v": 1,
        "path": path.display().to_string(),
    });
    let text = serde_json::to_string_pretty(&body)
        .map_err(|err| coded("vault", format!("序列化库文件位置失败: {err}")))?;
    let target = location_path(data_dir);
    write_private_file(&target, text.as_bytes())
        .map_err(|_| coded("vault", format!("保存库文件位置失败: {}", target.display())))
}

fn clear_located_vault(data_dir: &Path) -> Result<(), String> {
    let target = location_path(data_dir);
    match fs::remove_file(&target) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(coded(
            "vault",
            format!("清除库文件位置失败 ({err}): {}", target.display()),
        )),
    }
}

/// 一个目录（以及可选的既有文件）当前是否真的能写。
///
/// 目录存在 ≠ 能写：Windows 上以低完整性级别运行的进程连「我的文档」「桌面」
/// 都会被拒绝（ACCESS_DENIED），而 `fs::write` 的错误信息又很难读懂。先真写
/// 一个探针文件，能给出确定的结论，也让 UI 可以在导出时体面地退回数据目录。
fn probe_writable(dir: &Path, existing_file: Option<&Path>) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(coded(
            "export_dir",
            format!("目录不存在: {}", dir.display()),
        ));
    }
    let probe = dir.join(format!(".mend-write-probe-{}", Uuid::new_v4()));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
        }
        Err(err) => {
            return Err(coded(
                "export_dir",
                format!("目录不可写 ({err}): {}", dir.display()),
            ));
        }
    }
    if let Some(file) = existing_file.filter(|file| file.exists()) {
        if let Err(err) = fs::OpenOptions::new().read(true).write(true).open(file) {
            return Err(coded(
                "export_dir",
                format!("文件不可写 ({err}): {}", file.display()),
            ));
        }
    }
    Ok(())
}

/// 文件开头是否像 SQLite 库。空文件放行（SQLite 会把它初始化成一座库）；
/// 用户误选了图片或 `.mendbak` 备份时，早点给出明确提示，而不是让 SQLite
/// 抛一句 `file is not a database`。
fn looks_like_sqlite(path: &Path) -> Result<bool, String> {
    use std::io::Read;
    let mut file = fs::File::open(path)
        .map_err(|err| coded("vault", format!("读取 {} 失败: {err}", path.display())))?;
    let mut head = vec![0u8; SQLITE_MAGIC.len()];
    let read = file
        .read(&mut head)
        .map_err(|err| coded("vault", format!("读取 {} 失败: {err}", path.display())))?;
    head.truncate(read);
    Ok(head.is_empty() || head == SQLITE_MAGIC)
}

fn ensure_conn(backend: &mut Backend) -> Result<(), String> {
    if backend.conn.is_none() {
        // busy_timeout 由 db::open_and_migrate 在任何读写之前统一设置
        //（覆盖 open / pragma / migrate 全程），这里不再重复设置。
        // 备份导入的临时连接（validate_backup_file）走同一个入口，同样有忙等待。
        let conn = db::open_and_migrate(&backend.db_path).map_err(|err| {
            let message = err.to_string();
            if message.contains("readonly") || message.contains("unable to open database file") {
                // Keep the OS-level detail but use a code the UI can explain.
                coded(
                    "db_readonly",
                    format!("{message} @ {}", backend.db_path.display()),
                )
            } else {
                domain(err)
            }
        })?;
        backend.conn = Some(conn);
    }
    Ok(())
}

fn status_of(backend: &Backend) -> Result<VaultStatus, String> {
    let initialized = match backend.conn.as_ref() {
        Some(conn) => db::is_initialized(conn).map_err(domain)?,
        None => false,
    };
    Ok(VaultStatus {
        initialized,
        unlocked: backend.session.is_some(),
        data_dir: backend.data_dir.display().to_string(),
        db_path: backend.db_path.display().to_string(),
    })
}

fn require_session(backend: &Backend) -> Result<&Session, String> {
    backend
        .session
        .as_ref()
        .ok_or_else(|| coded("locked", "库未解锁"))
}

fn require_conn(backend: &Backend) -> Result<&Connection, String> {
    backend
        .conn
        .as_ref()
        .ok_or_else(|| coded("db", "本地库尚未打开"))
}

fn ensure_unlocked(backend: &mut Backend) -> Result<(), String> {
    ensure_conn(backend)?;
    if backend.session.is_none() {
        return Err(coded("locked", "库未解锁"));
    }
    Ok(())
}

/// Windows 上为「低完整性级别」进程（典型如 `nsh dev` 宿主）预留的可写目录
/// `LocalLow` 下的应用目录。`nsh dev` 宿主通常跑在 Low 完整性级别，无法写入
/// Medium 级别的 `%APPDATA%`/`%LOCALAPPDATA%`/`%USERPROFILE%`/`%TEMP%`，但
/// `LocalLow` 就是为此而存在的可写位置——因此它是 dev 模式下最可靠的兜底候选。
fn local_low_dir() -> Option<PathBuf> {
    let userprofile = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(
        userprofile
            .join("AppData")
            .join("LocalLow")
            .join("com.mend.app"),
    )
}

// ---------------------------------------------------------------------------
// Small file helpers
// ---------------------------------------------------------------------------

/// 只在 Unix 上收窄权限：Windows 上文件继承所在目录的 ACL，
/// 与该目录里的 `mend.db` 同级同权，改不了更多。
fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    fs::write(path, bytes)
        .map_err(|err| coded("vault", format!("写入 {} 失败: {err}", path.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// 把路径里的正斜杠换成平台原生分隔符。
///
/// `nsh.json` 的 `dataDir` 写成 `${homeDir}/AppData/Roaming/mend`，在 Windows
/// 展开后就是 `C:\Users\x/AppData/Roaming/mend` 这种混合分隔符路径。传给
/// `explorer.exe` 时它把 `/AppData/...` 当命令行开关，结果打开默认的「文档」
/// 而不是目标目录；混合写法还会让「最近使用」把同一个库记成两条。所有进入
/// 偏好/指针/文件管理器参数的路径都先过这一层。
#[cfg(target_os = "windows")]
fn native_path(path: &Path) -> PathBuf {
    PathBuf::from(path.to_string_lossy().replace('/', "\\"))
}

#[cfg(not(target_os = "windows"))]
fn native_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// 用系统文件管理器打开一个目录。
///
/// 不用 nsh 的 `reveal_path`（`SHOpenFolderAndSelectItems`）作为首选：
/// 进程的完整性级别与 Explorer 不一致时它返回 `access denied`，而且它要经
/// nsh 的文件请求通道，那条链路在部分环境里还会把 `storage.json` 的写入
/// 错误暴露出来（用户实际遇到的就是这条）。自己起进程最简单也最稳。
#[cfg(target_os = "windows")]
fn spawn_opener(dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    /// 不弹控制台窗口。
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("explorer.exe")
        .arg(native_path(dir))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[cfg(target_os = "macos")]
fn spawn_opener(dir: &Path) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn spawn_opener(dir: &Path) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[cfg(not(any(target_os = "windows", unix)))]
fn spawn_opener(_dir: &Path) -> Result<(), String> {
    Err("当前平台没有文件管理器".into())
}

/// 打开文件管理器并**选中**该文件（Windows 的 `/select,`）。
#[cfg(target_os = "windows")]
fn spawn_revealer(file: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    /// 不弹控制台窗口。
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", native_path(file).display()))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|err| err.to_string())
}

#[cfg(not(target_os = "windows"))]
fn spawn_revealer(file: &Path) -> Result<(), String> {
    match file.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => spawn_opener(dir),
        _ => Err("无法定位文件所在目录".into()),
    }
}

/// 后台任务失败（panic / 运行时关闭）时的统一错误。
fn join_error(err: impl std::fmt::Display) -> String {
    coded("internal", format!("后台任务失败: {err}"))
}

// ---------------------------------------------------------------------------
// 诊断日志（用户可读、可编辑的 Markdown 文件）
// ---------------------------------------------------------------------------

/// 行由 TSX 侧格式化好后传入：原生层只负责落盘和清理，不接触任何业务字段，
/// 更不会把密码、密钥、备注明文写进来（见 AGENTS.md 的日志红线）。
const LOG_DIR: &str = "logs";
/// 文件名形如 `log-2026-12-06.md`：日期由 TSX 侧提供，原生层不需要时间库。
const LOG_PREFIX: &str = "log-";
const LOG_SUFFIX: &str = ".md";
/// 新建或轮转后的文件先写标题：Markdown 编辑器里直接可读可编辑。
const LOG_HEADER: &str = "# Mend 诊断日志\n\n";
/// 单个文件超过 1 MiB 就轮转：避免编辑器打开卡顿，也让占用有明确上限。
const LOG_MAX_BYTES: u64 = 1024 * 1024;
/// 同一天轮转文件保留份数（log-YYYY-MM-DD-1.md … -3.md），连同主文件最多 4 个。
const LOG_KEEP_ROTATED: usize = 3;
/// 超过这个天数的日志文件在下次写入时删掉。
const LOG_RETENTION_DAYS: u64 = 30;

/// `YYYY-MM-DD` 校验，同时挡住日期参数里夹带路径分隔符。
fn valid_date_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 10
        && bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[4] == b'-'
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[7] == b'-'
        && bytes[8..10].iter().all(u8::is_ascii_digit)
}

fn valid_log_date(date: &str) -> bool {
    date.len() == 10 && valid_date_bytes(date.as_bytes())
}

fn dated_log_path(log_dir: &Path, date: &str) -> PathBuf {
    log_dir.join(format!("{LOG_PREFIX}{date}{LOG_SUFFIX}"))
}

fn log_path_for(dir: &Path, date: &str) -> PathBuf {
    dated_log_path(&dir.join(LOG_DIR), date)
}

fn rotated_log_path(log_dir: &Path, date: &str, index: usize) -> PathBuf {
    log_dir.join(format!("{LOG_PREFIX}{date}-{index}{LOG_SUFFIX}"))
}

/// log-YYYY-MM-DD.md → log-YYYY-MM-DD-1.md → … → -3.md（最老的丢弃）。
fn rotate_logs_in(log_dir: &Path, date: &str) -> Result<(), String> {
    let _ = fs::remove_file(rotated_log_path(log_dir, date, LOG_KEEP_ROTATED));
    for index in (1..LOG_KEEP_ROTATED).rev() {
        let from = rotated_log_path(log_dir, date, index);
        if from.exists() {
            let _ = fs::rename(from, rotated_log_path(log_dir, date, index + 1));
        }
    }
    fs::rename(dated_log_path(log_dir, date), rotated_log_path(log_dir, date, 1))
        .map_err(|err| coded("log", format!("轮转日志文件失败: {err}")))
}

/// 文件名是否属于本模块的日志（别把用户自己放进 logs 目录的文件删掉）。
fn is_log_file_name(name: &str) -> bool {
    let Some(rest) = name
        .strip_prefix(LOG_PREFIX)
        .and_then(|rest| rest.strip_suffix(LOG_SUFFIX))
    else {
        return false;
    };
    let bytes = rest.as_bytes();
    if bytes.len() < 10 || !valid_date_bytes(bytes) {
        return false;
    }
    bytes.len() == 10
        || (bytes[10] == b'-' && bytes.len() > 11 && bytes[11..].iter().all(u8::is_ascii_digit))
}

/// 清理过期日志：`now` 由调用方传入，单测可以直接传未来时间验证而不改文件时间戳。
/// 清理失败一律静默——诊断设施不能反过来影响业务。
fn cleanup_logs_in(log_dir: &Path, now: SystemTime) {
    let Ok(entries) = fs::read_dir(log_dir) else {
        return;
    };
    for entry in entries.flatten() {
        if !is_log_file_name(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let Ok(modified) = entry.metadata().and_then(|meta| meta.modified()) else {
            continue;
        };
        if let Ok(age) = now.duration_since(modified) {
            if age.as_secs() > LOG_RETENTION_DAYS * 86_400 {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

/// 追加一行日志；只依赖传入目录，便于单测。调用方传进来的行已含末尾换行。
fn append_log_in(dir: &Path, date: &str, line: &str) -> Result<(), String> {
    let log_dir = dir.join(LOG_DIR);
    fs::create_dir_all(&log_dir)
        .map_err(|err| coded("log", format!("创建日志目录失败 ({err}): {}", log_dir.display())))?;
    let path = dated_log_path(&log_dir, date);
    let mut needs_header = !path.is_file();
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len().saturating_add(line.len() as u64) > LOG_MAX_BYTES {
            rotate_logs_in(&log_dir, date)?;
            needs_header = true;
        }
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|err| coded("log", format!("打开日志文件失败 ({err}): {}", path.display())))?;
    if needs_header {
        file.write_all(LOG_HEADER.as_bytes())
            .map_err(|err| coded("log", format!("写入日志标题失败: {err}")))?;
    }
    file.write_all(line.as_bytes())
        .map_err(|err| coded("log", format!("写入日志失败: {err}")))?;
    cleanup_logs_in(&log_dir, SystemTime::now());
    Ok(())
}

fn invalid_log_date() -> String {
    coded("log", "日志日期格式无效")
}

/// TSX 侧的统一日志入口。日志未初始化（数据目录尚未就绪）时静默丢弃。
pub fn write_log(date: String, line: String) -> Result<(), String> {
    if !valid_log_date(&date) {
        return Err(invalid_log_date());
    }
    let dir = {
        let backend = backend()?;
        backend.data_dir.clone()
    };
    if dir.as_os_str().is_empty() {
        return Ok(());
    }
    append_log_in(&dir, &date, &line)
}

/// 指定日期日志文件的完整路径（原生分隔符，便于界面上直接展示）。
pub fn log_file_path(date: String) -> Result<String, String> {
    if !valid_log_date(&date) {
        return Err(invalid_log_date());
    }
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Err(coded("log", "日志目录尚未就绪"));
    }
    Ok(native_path(&log_path_for(&backend.data_dir, &date))
        .display()
        .to_string())
}

/// 在系统文件管理器里打开日志目录（目录不存在时先建出来）。
/// 和 `reveal_icon_packs_dir` 一样优先自己起进程，避开 nsh 文件请求通道
/// 在部分 Windows 环境里的完整性级别/storage.json 问题。
pub async fn open_logs_dir() -> Result<(), String> {
    let dir = {
        let backend = backend()?;
        native_path(&backend.data_dir.join(LOG_DIR))
    };
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|err| {
            coded(
                "log",
                format!("创建日志目录失败 ({err}): {}", dir.display()),
            )
        })?;
    }
    if spawn_opener(&dir).is_ok() {
        return Ok(());
    }
    open_path(&dir)
        .await
        .map_err(|err| coded("log", format!("打开日志目录失败: {err}")))
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

pub fn init_sync(data_dir: Option<String>) -> Result<VaultStatus, String> {
    let primary = resolve_data_dir(data_dir)?;
    // 显式指定的目录就是唯一候选：不可写时报错而不是悄悄换到别的目录（见
    // candidate_data_dirs 的注释）。环境变量覆盖与便携目录都算显式——便携包
    // 的 data/ 不可写时若静默兜到 LocalLow，用户拷走文件夹就丢了库，比启动
    // 失败更危险。单测直接传临时目录时仍按老规则兜底。
    let explicit = env_data_dir_override().is_some_and(|dir| dir == primary)
        || portable_data_dir().is_some_and(|dir| dir == primary);
    let candidates = candidate_data_dirs(&primary, explicit);

    // 依次探测候选目录，使用第一个真正可写的；配置目录不可写时回退并把已有
    // 保险库迁移过去。全部不可写才给出带每个候选失败明细的诊断信息。
    let mut failures: Vec<String> = Vec::new();
    for candidate in &candidates {
        match prepare_dir(candidate) {
            Ok(()) => {
                // 用户自选的库文件优先：它的位置与数据目录无关，所以先读指针。
                // 指针指向的文件所在目录必须可写（可能是被拔掉的移动硬盘或只读
                // 目录），不可写就带着路径报错，而不是静默换回默认库。
                let located = read_located_vault(candidate);
                let db_path = match &located {
                    Some(path) => {
                        if let Some(parent) =
                            path.parent().filter(|dir| !dir.as_os_str().is_empty())
                        {
                            if let Err(err) = probe_writable(parent, Some(path)) {
                                return Err(rewrap_probe_error(err, "库文件"));
                            }
                        }
                        path.clone()
                    }
                    None => {
                        if candidate != &primary {
                            migrate_vault(&primary, candidate);
                        }
                        db::db_file_path(candidate)
                    }
                };
                let mut backend = backend()?;
                if backend.db_path != db_path {
                    backend.conn = None;
                    backend.session = None;
                }
                backend.data_dir = candidate.clone();
                backend.db_path = db_path;
                // 老版本的单文件密钥 → 按库命名的密钥（只影响升级后的第一次启动）。
                migrate_legacy_device_key(&backend);
                ensure_conn(&mut backend)?;
                return status_of(&backend);
            }
            Err(err) => failures.push(format!("· {} → {}", candidate.display(), err)),
        }
    }

    Err(coded(
        "db_readonly",
        format!(
            "所有候选数据目录均不可写，无法启动：\n{}\n\n可设置环境变量 MEND_DATA_DIR 或 MEND_DEV_DATA_DIR 指向一个可写目录后重试。",
            failures.join("\n")
        ),
    ))
}

/// `probe_writable` 用的是导出场景的错误码（`export_dir`）。库文件场景下它
/// 意味着「库文件不可用」，换成 `db_readonly` 才能命中 UI 已有的操作指引文案。
fn rewrap_probe_error(err: String, what: &str) -> String {
    let message = err
        .split_once('|')
        .map(|(_, message)| message.to_string())
        .unwrap_or(err);
    coded("db_readonly", format!("{what}不可用: {message}"))
}

pub fn status_sync() -> Result<VaultStatus, String> {
    let backend = backend()?;
    status_of(&backend)
}

#[cfg(test)]
fn setup_sync(master_password: String) -> Result<VaultStatus, String> {
    let mut backend = backend()?;
    ensure_conn(&mut backend)?;
    if backend.session.is_some() {
        return status_of(&backend);
    }
    let conn = require_conn(&backend)?;
    let keys = vault::setup(conn, &master_password).map_err(domain)?;
    backend.session = Some(Session {
        dek: keys.dek,
        kdf: keys.kdf,
    });
    status_of(&backend)
}

#[cfg(test)]
fn unlock_sync(master_password: String) -> Result<VaultStatus, String> {
    let mut backend = backend()?;
    ensure_conn(&mut backend)?;
    if backend.session.is_some() {
        return status_of(&backend);
    }
    let conn = require_conn(&backend)?;
    let keys = vault::unlock(conn, &master_password).map_err(domain)?;
    backend.session = Some(Session {
        dek: keys.dek,
        kdf: keys.kdf,
    });
    status_of(&backend)
}

fn lock_sync() -> Result<(), String> {
    let mut backend = backend()?;
    backend.session = None;
    Ok(())
}

// ---------------------------------------------------------------------------
// 切换库文件 / 选择库文件
// ---------------------------------------------------------------------------

/// 切换到 `path` 指向的库文件；`None` 表示回到数据目录里的默认 `mend.db`。
///
/// 切换会关闭当前连接并清掉会话密钥（等价于锁定），然后用新文件重新建连接。
/// 所有校验都在动状态之前完成；`ensure_conn` 万一失败会把指针回滚，避免应用
/// 停在「记住了一个打不开的库」这种状态。
pub fn switch_vault_sync(path: Option<String>) -> Result<VaultStatus, String> {
    // 数据库文件的校验与位置写入不碰连接，先在锁外算清楚（少占一次锁）。
    let mut backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Err(coded("vault", "数据目录尚未就绪，请重启应用"));
    }
    let data_dir = backend.data_dir.clone();
    let previous = read_located_vault(&data_dir);

    let target = match path.as_deref().map(str::trim).filter(|raw| !raw.is_empty()) {
        Some(raw) => {
            let path = native_path(&PathBuf::from(raw));
            if path.is_dir() {
                return Err(coded(
                    "vault",
                    format!("这是一个文件夹，请选择数据库文件: {}", path.display()),
                ));
            }
            let parent = path
                .parent()
                .filter(|dir| !dir.as_os_str().is_empty())
                .ok_or_else(|| coded("vault", format!("路径不合法: {}", path.display())))?
                .to_path_buf();
            if !parent.is_dir() {
                return Err(coded("vault", format!("目录不存在: {}", parent.display())));
            }
            if path.exists() && !looks_like_sqlite(&path)? {
                return Err(coded(
                    "vault_not_db",
                    format!("这个文件不是 Mend 数据库: {}", path.display()),
                ));
            }
            probe_writable(&parent, Some(&path))
                .map_err(|err| rewrap_probe_error(err, "库文件所在目录"))?;
            write_located_vault(&data_dir, &path)?;
            Some(path)
        }
        None => {
            clear_located_vault(&data_dir)?;
            None
        }
    };

    let db_path = target.unwrap_or_else(|| db::db_file_path(&data_dir));
    if backend.db_path != db_path {
        backend.conn = None;
        backend.session = None;
        backend.db_path = db_path;
    }
    match ensure_conn(&mut backend) {
        Ok(()) => status_of(&backend),
        Err(err) => {
            // 回滚到切换前的指针与路径，让用户还能回到原来那座库。
            if let Some(path) = previous.as_deref() {
                let _ = write_located_vault(&data_dir, path);
            } else {
                let _ = clear_located_vault(&data_dir);
            }
            backend.conn = None;
            backend.session = None;
            backend.db_path = previous.unwrap_or_else(|| db::db_file_path(&data_dir));
            let _ = ensure_conn(&mut backend);
            Err(err)
        }
    }
}

/// 用系统「打开文件」对话框选一个已有库文件；取消时 `None`。
pub async fn pick_vault_file(
    title: String,
    button_label: String,
    start_dir: Option<String>,
) -> Result<Option<String>, String> {
    let mut dialog = OpenDialog::files().multiple(false).filter(FileFilter::new(
        "Mend 数据库",
        ["menddb", "db", "sqlite", "sqlite3"],
    ));
    if !button_label.trim().is_empty() {
        dialog = dialog.button_label(button_label);
    }
    if !title.trim().is_empty() {
        dialog = dialog.title(title);
    }
    if let Some(dir) = start_dir.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.directory(dir);
    }
    match pick_paths(dialog).await {
        Ok(Some(paths)) => Ok(paths
            .into_iter()
            .next()
            .map(|path| path.display().to_string())),
        Ok(None) => Ok(None),
        Err(err) => Err(coded("vault", format!("打开文件选择窗口失败: {err}"))),
    }
}

/// 用系统「保存文件」对话框指定一个新库文件的位置；取消时 `None`。
///
/// 只返回路径，不创建文件——真正的建库发生在用户设好主密码之后
/// （`setup`），避免留下一个空文件让人误解成「已经有库了」。
pub async fn pick_new_vault_file(
    title: String,
    button_label: String,
    start_dir: Option<String>,
    file_name: Option<String>,
) -> Result<Option<String>, String> {
    let mut dialog = SaveDialog::new().filter(FileFilter::new("Mend 数据库", ["menddb"]));
    if let Some(name) = file_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        dialog = dialog.file_name(name);
    }
    if !button_label.trim().is_empty() {
        dialog = dialog.button_label(button_label);
    }
    if !title.trim().is_empty() {
        dialog = dialog.title(title);
    }
    if let Some(dir) = start_dir.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.directory(dir);
    }
    match pick_save_path(dialog).await {
        Ok(Some(path)) => Ok(Some(path.display().to_string())),
        Ok(None) => Ok(None),
        Err(err) => Err(coded("vault", format!("打开保存窗口失败: {err}"))),
    }
}

// --- 异步变体：把 Argon2 派生挪到运行时阻塞线程池 -----------------------
//
// 同步导出会让引擎线程在派生期间完全无法绘制（debug 构建下 64 MiB/t3 的
// Argon2id 实测约 1.5 秒），用户看到的就是「点了解锁没反应，一秒后突然跳
// 主界面」。这里只把**纯 CPU** 的部分（`vault::prepare_*` / `challenge.solve`）
// 放进 `blocking`，读写连接与写 signal 仍留在引擎线程。

pub async fn setup_async(master_password: String) -> Result<VaultStatus, String> {
    {
        let mut backend = backend()?;
        ensure_conn(&mut backend)?;
        if backend.session.is_some() {
            return status_of(&backend);
        }
    }
    let prepared = blocking(move || vault::prepare_setup(&master_password).map_err(domain))
        .await
        .map_err(join_error)??;
    let mut backend = backend()?;
    if backend.session.is_some() {
        return status_of(&backend);
    }
    let conn = require_conn(&backend)?;
    let keys = vault::apply_setup(conn, prepared).map_err(domain)?;
    backend.session = Some(Session {
        dek: keys.dek,
        kdf: keys.kdf,
    });
    status_of(&backend)
}

pub async fn unlock_async(master_password: String) -> Result<VaultStatus, String> {
    let challenge = {
        let mut backend = backend()?;
        ensure_conn(&mut backend)?;
        if backend.session.is_some() {
            return status_of(&backend);
        }
        let conn = require_conn(&backend)?;
        vault::challenge(conn).map_err(domain)?
    };
    let keys = blocking(move || challenge.solve(&master_password).map_err(domain))
        .await
        .map_err(join_error)??;
    let mut backend = backend()?;
    backend.session = Some(Session {
        dek: keys.dek,
        kdf: keys.kdf,
    });
    status_of(&backend)
}

pub async fn change_password_async(
    old_password: String,
    new_password: String,
) -> Result<(), String> {
    let challenge = {
        let mut backend = backend()?;
        ensure_unlocked(&mut backend)?;
        let conn = require_conn(&backend)?;
        vault::challenge(conn).map_err(domain)?
    };
    let prepared = blocking(move || {
        vault::prepare_rewrap(&challenge, &old_password, &new_password).map_err(domain)
    })
    .await
    .map_err(join_error)??;
    let mut backend = backend()?;
    ensure_unlocked(&mut backend)?;
    let conn = require_conn(&backend)?;
    let keys = vault::apply_rewrap(conn, prepared).map_err(domain)?;
    if let Some(session) = backend.session.as_mut() {
        session.kdf = keys.kdf;
    }
    refresh_device_key(&backend)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 免主密码解锁（device key）
// ---------------------------------------------------------------------------
//
// 打开这个开关时，把当前会话的 DEK 写进数据目录的 `device-unlock.key`，
// 启动时直接用它建会话，不再向用户要主密码。
//
// 代价必须说清楚：这个文件就是明文密钥，能读数据目录的人就能读库——
// 安全性等于「这台机器的系统账户」。主密码本身仍然有效，随时可以关掉开关
// （删文件）恢复成必须输密码。
//
// 文件里同时记下库的 salt：恢复备份会把库换成另一套密钥，salt 不匹配时
// 这个文件就作废，避免用旧 DEK 打开新库导致所有字段解密失败。

/// 每个库文件一个密钥文件：`device-unlock-<path hash>.key`。
///
/// 两座库来回切换时，各自的免密码解锁互不覆盖；把库文件拷到别处（或换台机器）
/// 也拿不到这把钥匙，仍然要输主密码——"这台机器"才是信任边界。
fn device_key_path(backend: &Backend) -> PathBuf {
    let key = fnv1a64(&backend.db_path.display().to_string().to_lowercase());
    backend
        .data_dir
        .join(format!("device-unlock-{key:016x}.key"))
}

/// FNV-1a：稳定、无依赖，只用来给文件名做区分（撞车了还有 salt 校验兜底）。
fn fnv1a64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 早期版本只有一个不带后缀的 `device-unlock.key`。首次启动时把它挪到
/// 「按库命名」的新文件名上，免得升级后免密码解锁悄悄失效。
fn migrate_legacy_device_key(backend: &Backend) {
    let legacy = backend.data_dir.join(DEVICE_KEY_FILE);
    if !legacy.exists() {
        return;
    }
    let target = device_key_path(backend);
    if target.exists() {
        return;
    }
    let _ = fs::rename(&legacy, &target);
}

fn device_key_body(salt: &[u8], dek: &[u8]) -> String {
    format!(
        "{{\"v\":1,\"salt\":\"{}\",\"dek\":\"{}\"}}",
        B64.encode(salt),
        B64.encode(dek)
    )
}

fn parse_device_key(raw: &str) -> Result<(Vec<u8>, String), String> {
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|_| coded("device_key", "免密码解锁密钥文件已损坏，请在设置里重新开启"))?;
    let salt = value
        .get("salt")
        .and_then(|item| item.as_str())
        .and_then(|item| B64.decode(item).ok())
        .ok_or_else(|| coded("device_key", "免密码解锁密钥文件已损坏，请在设置里重新开启"))?;
    let dek = value
        .get("dek")
        .and_then(|item| item.as_str())
        .ok_or_else(|| coded("device_key", "免密码解锁密钥文件已损坏，请在设置里重新开启"))?
        .to_string();
    Ok((salt, dek))
}

pub fn device_unlock_enabled_sync() -> Result<bool, String> {
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(false);
    }
    Ok(device_key_path(&backend).exists())
}

pub fn enable_device_unlock_sync() -> Result<bool, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    if backend.data_dir.as_os_str().is_empty() {
        return Err(coded("vault", "数据目录尚未就绪"));
    }
    let conn = require_conn(&backend)?;
    let (salt, _) = vault::read_salt_and_kdf(conn).map_err(domain)?;
    // 用完即清零（文件里是明文密钥，内存里不留第二份）。
    let body = Zeroizing::new(device_key_body(&salt, &*session.dek));
    let path = device_key_path(&backend);
    write_private_file(&path, body.as_bytes())?;
    Ok(true)
}

pub fn disable_device_unlock_sync() -> Result<bool, String> {
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(false);
    }
    let path = device_key_path(&backend);
    match fs::remove_file(&path) {
        Ok(()) => Ok(false),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(coded(
            "vault",
            format!("删除 {} 失败: {err}", path.display()),
        )),
    }
}

/// 改主密码会换 salt：免密码解锁的密钥文件里记着旧 salt，必须跟着刷新，
/// 否则下次启动会被判成「密钥已失效」。文件不存在时什么也不做。
fn refresh_device_key(backend: &Backend) -> Result<(), String> {
    let path = device_key_path(backend);
    if !path.exists() {
        return Ok(());
    }
    let session = require_session(backend)?;
    let conn = require_conn(backend)?;
    let (salt, _) = vault::read_salt_and_kdf(conn).map_err(domain)?;
    let body = Zeroizing::new(device_key_body(&salt, &*session.dek));
    write_private_file(&path, body.as_bytes())
}

pub fn unlock_with_device_key_sync() -> Result<VaultStatus, String> {
    let mut backend = backend()?;
    ensure_conn(&mut backend)?;
    if backend.session.is_some() {
        return status_of(&backend);
    }
    let path = device_key_path(&backend);
    let raw = fs::read_to_string(&path).map_err(|_| coded("vault", "未开启免主密码解锁"))?;
    let (stored_salt, stored_dek) = parse_device_key(&raw)?;

    let conn = require_conn(&backend)?;
    let (current_salt, _) = vault::read_salt_and_kdf(conn).map_err(domain)?;
    if stored_salt != current_salt {
        // 库被换掉了（恢复备份），旧 DEK 已与新库不匹配：直接作废，让用户
        // 用主密码解锁一次，而不是带着错密钥把整库读成「解密失败」。
        let _ = fs::remove_file(&path);
        return Err(coded(
            "device_key",
            "免主密码解锁密钥已失效（库已被替换），请用主密码解锁后在设置里重新开启",
        ));
    }

    let mut bytes = B64
        .decode(stored_dek.trim())
        .map_err(|_| coded("device_key", "免密码解锁密钥文件已损坏，请在设置里重新开启"))?;
    if bytes.len() != mend_core::crypto::DEK_LEN {
        bytes.zeroize();
        return Err(coded(
            "device_key",
            "免密码解锁密钥文件已损坏，请在设置里重新开启",
        ));
    }
    let mut dek = Zeroizing::new([0u8; mend_core::crypto::DEK_LEN]);
    dek.copy_from_slice(&bytes);
    bytes.zeroize();

    let keys = vault::session_from_dek(conn, dek).map_err(domain)?;
    backend.session = Some(Session {
        dek: keys.dek,
        kdf: keys.kdf,
    });
    status_of(&backend)
}

// ---------------------------------------------------------------------------
// 应用更新（只读检查；下载/校验/安装全部由 nsh 运行时的 updater 完成）
// ---------------------------------------------------------------------------

/// 运行时更新器的暂存目录名与「下载完成并通过校验」的代码包文件名
/// （`nsh-core` 的 updater 模块）：`downloadPackage` 校验通过后把
/// `next.nshpkg.part` 重命名为 `next.nshpkg`，应用的启动器在下次启动时
/// 运行它。两个名字必须与运行时保持一致，这里只读不改。
const UPDATES_DIR: &str = "updates";
const NEXT_PACKAGE_FILE: &str = "next.nshpkg";

/// 是否已经有一个完整下载、校验通过的代码包躺在数据目录里等下次启动。
///
/// 基准目录用 nsh 提供的应用数据目录（与运行时更新器写入的
/// `sys.data_dir` 同源），而不是保险库的兜底目录链：更新器只认它自己
/// 解析出的目录，这里若用别的目录就会漏报。`init` 已把该目录写进
/// `Backend.data_dir`（TSX 侧传的就是 `process.dataDir`），所以这里只读
/// 字段、不调 ambient `data_dir()`——它是 ambient 服务，同步导出在引擎
/// 线程上调用会 panic（no reactive runtime），实测打包版启动即炸。
/// 文件不存在（还没下载完、用户手动关闭时校验未完成、或启动器已应用并
/// 清理）一律返回 `false`。
pub fn check_package_ready() -> Result<bool, String> {
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(false);
    }
    Ok(backend
        .data_dir
        .join(UPDATES_DIR)
        .join(NEXT_PACKAGE_FILE)
        .is_file())
}

/// nsh 0.7.2 的 OTA 目录错位：JS 侧的 `downloadPackage` 把包写进引擎的
/// `dataDir/updates`（我们这里是 `%APPDATA%\mend\updates`），但打包应用的
/// 启动器 `updates::launch()` 从「系统支持目录 / app id / updates」读取
///（`%APPDATA%\com.mend.app\updates`）。两侧不一致时，包下载、校验、重启
/// 全都成功，启动器却永远看不到它，于是每次启动又弹同一个更新框。
///
/// 这里在重启前把已校验的 `next.nshpkg` 投递到启动器真正读取的位置，
/// 并移除数据目录里的副本（避免升级后 `detectReadyPackage` 继续误报）。
/// 启动器会用自己的 roots 重新验签，因此复制不降低安全性。
const APP_ID: &str = "com.mend.app";

fn launcher_support_dir() -> Result<PathBuf, String> {
    let dir = if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        std::env::var_os("HOME")
            .map(|home| PathBuf::from(home).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .filter(|dir| !dir.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
            })
    }
    .ok_or_else(|| coded("vault", "无法定位启动器的更新目录：系统没有提供用户支持目录"))?;
    Ok(native_path(&dir))
}

/// 把 `data_dir/updates/next.nshpkg` 投递到 `support_dir/<app id>/updates/`。
/// 返回是否真的投递了包；没有包或两侧本来就是同一目录时返回 false。
fn stage_package_for_launch_in(data_dir: &Path, support_dir: &Path) -> Result<bool, String> {
    let source = data_dir.join(UPDATES_DIR).join(NEXT_PACKAGE_FILE);
    if !source.is_file() {
        return Ok(false);
    }
    let target_dir = native_path(&support_dir.join(APP_ID).join(UPDATES_DIR));
    let target = target_dir.join(NEXT_PACKAGE_FILE);
    if source == target {
        return Ok(false);
    }
    fs::create_dir_all(&target_dir)
        .map_err(|err| coded("vault", format!("创建启动器更新目录失败: {err}")))?;

    // 同目录临时文件中转 + 原子改名：启动器不会读到写了一半的包。
    let temp = target_dir.join(format!("next-{}.nshpkg.tmp", Uuid::new_v4()));
    let result = (|| -> Result<(), String> {
        fs::copy(&source, &temp)
            .map_err(|err| coded("vault", format!("投递更新包失败: {err}")))?;
        let expected = fs::metadata(&source)
            .map_err(|err| coded("vault", format!("读取更新包大小失败: {err}")))?
            .len();
        let actual = fs::metadata(&temp)
            .map_err(|err| coded("vault", format!("读取投递包大小失败: {err}")))?
            .len();
        if expected != actual {
            return Err(coded("vault", "更新包投递不完整，请重试"));
        }
        fs::rename(&temp, &target)
            .map_err(|err| coded("vault", format!("更新包就位失败: {err}")))?;
        fs::remove_file(&source)
            .map_err(|err| coded("vault", format!("清理已投递的更新包失败: {err}")))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result?;
    Ok(true)
}

/// 应用重启前调用；隔离数据目录（开发/headless）不碰整机共享位置。
pub fn stage_package_for_launch() -> Result<bool, String> {
    if isolated() {
        return Ok(false);
    }
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(false);
    }
    stage_package_for_launch_in(&backend.data_dir, &launcher_support_dir()?)
}

// ---------------------------------------------------------------------------
// UI 偏好（非敏感；解锁前就要读，因此不进数据库）
// ---------------------------------------------------------------------------

pub fn load_preferences_sync() -> Result<String, String> {
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(String::new());
    }
    let path = backend.data_dir.join(PREFERENCES_FILE);
    match fs::read_to_string(&path) {
        Ok(text) => Ok(text),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(err) => Err(coded(
            "vault",
            format!("读取偏好失败 ({err}): {}", path.display()),
        )),
    }
}

pub fn save_preferences_sync(json: String) -> Result<(), String> {
    let backend = backend()?;
    if backend.data_dir.as_os_str().is_empty() {
        return Ok(());
    }
    let path = backend.data_dir.join(PREFERENCES_FILE);
    fs::write(&path, json.as_bytes())
        .map_err(|err| coded("vault", format!("保存偏好失败 ({err}): {}", path.display())))
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

fn summary_of(row: &EntryRowEnc) -> EntrySummary {
    EntrySummary {
        id: row.id.clone(),
        category_id: row.category_id.clone(),
        title: row.title.clone(),
        url: row.url.clone(),
        favorite: row.favorite,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
        archived: row.archived,
        sort_order: row.sort_order,
    }
}

fn list_entries_sync(filter: ListFilter) -> Result<Vec<EntrySummary>, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let dek = &*session.dek;

    let keyword = filter
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|keyword| !keyword.is_empty())
        .map(str::to_lowercase);
    let mut rows = match filter.bucket.as_str() {
        "trash" => db::list_trashed_entries(conn).map_err(domain)?,
        "archive" => db::list_archived_entries(conn).map_err(domain)?,
        "favorites" => db::list_entries(conn, filter.category_id.as_deref(), None)
            .map_err(domain)?
            .into_iter()
            .filter(|row| row.favorite)
            .collect(),
        "uncategorized" => db::list_entries(conn, None, None)
            .map_err(domain)?
            .into_iter()
            .filter(|row| row.category_id.is_none())
            .collect(),
        "category" => {
            let Some(category_id) = filter.category_id.as_deref() else {
                return Err(coded("vault", "缺少分类 id"));
            };
            db::list_entries(conn, Some(category_id), None).map_err(domain)?
        }
        _ => db::list_entries(conn, None, None).map_err(domain)?,
    };

    if let Some(keyword) = keyword {
        let mut matched = Vec::with_capacity(rows.len());
        for row in rows {
            let view = entries::decrypt_row(dek, &row).map_err(domain)?;
            let haystack = format!(
                "{} {} {} {} {} {}",
                view.title,
                view.username,
                view.email,
                view.phone,
                view.url.as_deref().unwrap_or_default(),
                view.notes
            )
            .to_lowercase();
            if haystack.contains(&keyword) {
                matched.push(row);
            }
        }
        rows = matched;
    }

    let mut summaries: Vec<EntrySummary> = rows.iter().map(summary_of).collect();
    // The desktop UI applies its own locale-aware/manual order; this is the
    // stable default order for every bucket.
    summaries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(summaries)
}

fn get_entry_sync(id: String) -> Result<EntryView, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let row = db::get_entry_any(conn, &id)
        .map_err(domain)?
        .ok_or_else(|| coded("not_found", format!("条目 {id}")))?;
    entries::decrypt_row(&session.dek, &row)
        .map(entry_view)
        .map_err(domain)
}

fn entry_view(view: entries::EntryView) -> EntryView {
    EntryView {
        id: view.id,
        category_id: view.category_id,
        title: view.title,
        url: view.url,
        username: view.username,
        password: view.password,
        email: view.email,
        phone: view.phone,
        notes: view.notes,
        favorite: view.favorite,
        created_at: view.created_at,
        updated_at: view.updated_at,
        deleted_at: view.deleted_at,
        archived: view.archived,
        sort_order: view.sort_order,
    }
}

fn entry_input(input: EntryInput) -> entries::EntryInput {
    entries::EntryInput {
        category_id: input.category_id,
        title: input.title,
        url: input.url,
        username: input.username,
        password: input.password,
        email: input.email,
        phone: input.phone,
        notes: input.notes,
        favorite: input.favorite,
        // 标签功能已移除；core 的 tags 列只保留空数组以兼容旧库结构。
        tags: Vec::new(),
    }
}

fn create_entry_sync(input: EntryInput) -> Result<EntryView, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let dek = &*session.dek;
    let id = Uuid::new_v4().to_string();
    let now = db::now_ms();
    let mut row =
        entries::encrypt_input(dek, &id, &entry_input(input), now, now).map_err(domain)?;
    row.sort_order = db::next_entry_sort_order(conn, row.category_id.as_deref()).map_err(domain)?;
    db::insert_entry(conn, &row).map_err(domain)?;
    entries::decrypt_row(dek, &row)
        .map(entry_view)
        .map_err(domain)
}

fn update_entry_sync(id: String, input: EntryInput) -> Result<EntryView, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let dek = &*session.dek;
    let existing = db::get_entry_any(conn, &id)
        .map_err(domain)?
        .ok_or_else(|| coded("not_found", format!("条目 {id}")))?;
    let now = db::now_ms();
    let mut row = entries::encrypt_input(dek, &id, &entry_input(input), existing.created_at, now)
        .map_err(domain)?;
    row.sort_order = existing.sort_order;
    row.archived = existing.archived;
    db::update_entry(conn, &row).map_err(domain)?;
    entries::decrypt_row(dek, &row)
        .map(entry_view)
        .map_err(domain)
}

fn set_favorite_sync(id: String, favorite: bool) -> Result<EntrySummary, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let mut row = db::get_entry_any(conn, &id)
        .map_err(domain)?
        .ok_or_else(|| coded("not_found", format!("条目 {id}")))?;
    row.favorite = favorite;
    row.updated_at = db::now_ms();
    db::update_entry(conn, &row).map_err(domain)?;
    Ok(summary_of(&row))
}

fn delete_entry_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::delete_entry(require_conn(&backend)?, &id).map_err(domain)
}

fn restore_entry_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::restore_entry(require_conn(&backend)?, &id).map_err(domain)
}

fn purge_entry_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::purge_entry(require_conn(&backend)?, &id).map_err(domain)
}

fn purge_all_trash_sync() -> Result<u64, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let count = db::purge_all_trashed(require_conn(&backend)?).map_err(domain)?;
    Ok(count as u64)
}

fn archive_entry_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::archive_entry(require_conn(&backend)?, &id).map_err(domain)
}

fn unarchive_entry_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::unarchive_entry(require_conn(&backend)?, &id).map_err(domain)
}

fn reorder_entries_sync(ids: Vec<String>) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::reorder_entries(require_conn(&backend)?, &ids).map_err(domain)
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

fn category_of(row: db::CategoryRow) -> Category {
    Category {
        id: row.id,
        name: row.name,
        color: row.color,
        icon: row.icon,
        sort_order: row.sort_order,
        entry_count: row.entry_count,
    }
}

fn validate_category_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(coded("vault", "分类名称不能为空"));
    }
    if name.chars().count() > 40 {
        return Err(coded("vault", "分类名称过长（上限 40 字）"));
    }
    Ok(name.to_string())
}

fn list_categories_sync() -> Result<Vec<Category>, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let rows = db::list_categories(require_conn(&backend)?).map_err(domain)?;
    Ok(rows.into_iter().map(category_of).collect())
}

fn create_category_sync(input: CategoryInput) -> Result<Category, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let name = validate_category_name(&input.name)?;
    let color = db::validate_category_color(&input.color).map_err(domain)?;
    let icon = db::validate_category_icon(&input.icon).map_err(domain)?;
    let id = Uuid::new_v4().to_string();
    db::create_category(conn, &id, &name, color.as_deref(), icon.as_deref()).map_err(domain)?;
    let row = db::list_categories(conn)
        .map_err(domain)?
        .into_iter()
        .find(|row| row.id == id)
        .ok_or_else(|| coded("db", "新建分类后未能读回"))?;
    Ok(category_of(row))
}

fn update_category_sync(id: String, input: CategoryInput) -> Result<Category, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let name = validate_category_name(&input.name)?;
    let color = db::validate_category_color(&input.color).map_err(domain)?;
    let icon = db::validate_category_icon(&input.icon).map_err(domain)?;
    db::rename_category(conn, &id, &name, color.as_deref(), icon.as_deref()).map_err(domain)?;
    let row = db::list_categories(conn)
        .map_err(domain)?
        .into_iter()
        .find(|row| row.id == id)
        .ok_or_else(|| coded("not_found", format!("分类 {id}")))?;
    Ok(category_of(row))
}

fn delete_category_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::delete_category(require_conn(&backend)?, &id).map_err(domain)
}

fn reorder_categories_sync(ids: Vec<String>) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::reorder_categories(require_conn(&backend)?, &ids).map_err(domain)
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

fn preset_input(input: PresetInput) -> presets::PresetInput {
    presets::PresetInput {
        field_type: input.field_type,
        label: input.label,
        value: input.value,
    }
}

fn preset_view(row: presets::PresetView) -> Preset {
    Preset {
        id: row.id,
        field_type: row.field_type,
        label: row.label,
        value: row.value,
        sort_order: row.sort_order,
    }
}

/// 解密后的预设行：同时保留密文行（删重复要用）与明文视图（比较要用）。
fn preset_pairs(
    conn: &Connection,
    dek: &[u8; DEK_LEN],
) -> Result<Vec<(PresetRowEnc, presets::PresetView)>, String> {
    let rows = db::list_presets(conn).map_err(domain)?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let view = presets::decrypt_row(dek, &row).map_err(domain)?;
        out.push((row, view));
    }
    Ok(out)
}

/// 去重键只看「字段类型 + 值（trim 后）」，完全忽略说明文字。
fn preset_key(field_type: &str, value: &str) -> (String, String) {
    (field_type.to_string(), value.trim().to_string())
}

/// 在创建/更新前找同类型的重复值；`except_id` 用于把正在编辑的那条排除掉。
fn duplicate_preset_id(
    pairs: &[(PresetRowEnc, presets::PresetView)],
    field_type: &str,
    value: &str,
    except_id: Option<&str>,
) -> Option<String> {
    let key = preset_key(field_type, value);
    pairs.iter().find_map(|(row, view)| {
        if except_id == Some(row.id.as_str()) {
            return None;
        }
        (preset_key(&view.field_type, &view.value) == key).then(|| row.id.clone())
    })
}

fn list_presets_sync() -> Result<Vec<Preset>, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let pairs = preset_pairs(conn, &session.dek)?;

    // 老库里可能有同类型同值的重复预设（说明不同也算重复）。读取时顺手清理：
    // db::list_presets 按 field_type + sort_order 排，保留第一条即可，
    // 删除只影响重复的密文行，不重写任何保留行的 AAD。
    let mut seen = HashSet::new();
    let mut duplicates = Vec::new();
    let mut out = Vec::with_capacity(pairs.len());
    for (row, view) in pairs {
        if seen.insert(preset_key(&view.field_type, &view.value)) {
            out.push(preset_view(view));
        } else {
            duplicates.push(row.id);
        }
    }
    for id in duplicates {
        db::delete_preset(conn, &id).map_err(domain)?;
    }
    Ok(out)
}

fn create_preset_sync(input: PresetInput) -> Result<Preset, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let input = preset_input(input);

    // 同类型同值已存在时直接返回原预设：说明文字不同不构成新预设。
    // UI 侧也会在输入停止 300ms 后隐藏「存为预设」，这里是数据层兜底。
    let pairs = preset_pairs(conn, &session.dek)?;
    if let Some(id) = duplicate_preset_id(&pairs, &input.field_type, &input.value, None) {
        if let Some((_, view)) = pairs.iter().find(|(row, _)| row.id == id) {
            return Ok(preset_view(view.clone()));
        }
    }

    let id = Uuid::new_v4().to_string();
    let sort_order = db::next_preset_sort(conn).map_err(domain)?;
    let row =
        presets::encrypt_input(&session.dek, &id, &input, sort_order, db::now_ms()).map_err(domain)?;
    db::insert_preset(conn, &row).map_err(domain)?;
    presets::decrypt_row(&session.dek, &row)
        .map(preset_view)
        .map_err(domain)
}

fn update_preset_sync(id: String, input: PresetInput) -> Result<Preset, String> {
    let backend = backend()?;
    let session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    let pairs = preset_pairs(conn, &session.dek)?;
    let existing = pairs
        .iter()
        .find(|(row, _)| row.id == id)
        .map(|(row, _)| row.clone())
        .ok_or_else(|| coded("not_found", format!("预设 {id}")))?;
    let input = preset_input(input);

    // 编辑成已存在的值时，保留正在编辑的这条，删掉旧的那条重复项。
    if let Some(duplicate) =
        duplicate_preset_id(&pairs, &input.field_type, &input.value, Some(&id))
    {
        db::delete_preset(conn, &duplicate).map_err(domain)?;
    }

    let row = presets::encrypt_input(
        &session.dek,
        &id,
        &input,
        existing.sort_order,
        existing.created_at,
    )
    .map_err(domain)?;
    db::update_preset(conn, &row).map_err(domain)?;
    presets::decrypt_row(&session.dek, &row)
        .map(preset_view)
        .map_err(domain)
}

fn delete_preset_sync(id: String) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::delete_preset(require_conn(&backend)?, &id).map_err(domain)
}

fn reorder_presets_sync(field_type: String, ids: Vec<String>) -> Result<(), String> {
    let backend = backend()?;
    require_session(&backend)?;
    db::reorder_presets(require_conn(&backend)?, &field_type, &ids).map_err(domain)
}

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

fn generate_password_sync(options: GeneratorOptions) -> Result<String, String> {
    if !(6..=64).contains(&options.length) {
        return Err(coded("vault", "长度需在 6–64 之间"));
    }
    let options = generator::GeneratorOptions {
        length: options.length as usize,
        uppercase: options.uppercase,
        lowercase: options.lowercase,
        digits: options.digits,
        symbols: options.symbols,
        exclude_ambiguous: options.exclude_ambiguous,
    };
    generator::generate(&options).map_err(domain)
}

// ---------------------------------------------------------------------------
// Settings (non-sensitive, stored in the `meta` table)
// ---------------------------------------------------------------------------

fn read_string(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    Ok(db::meta_get(conn, key)
        .map_err(domain)?
        .filter(|value| !value.trim().is_empty()))
}

fn read_i64(conn: &Connection, key: &str, fallback: i64) -> Result<i64, String> {
    Ok(read_string(conn, key)?
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback))
}

fn get_settings_sync() -> Result<Settings, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let conn = require_conn(&backend)?;
    Ok(Settings {
        language: read_string(conn, SETTING_LANGUAGE)?,
        theme: read_string(conn, SETTING_THEME)?.unwrap_or_else(|| "system".into()),
        auto_lock_minutes: read_i64(conn, SETTING_AUTO_LOCK, 15)?,
        update_check_interval_days: read_i64(conn, SETTING_UPDATE_DAYS, 7)?,
        last_update_check_ts: read_i64(conn, SETTING_LAST_UPDATE, 0)?,
    })
}

fn save_settings_sync(settings: Settings) -> Result<Settings, String> {
    let backend = backend()?;
    require_session(&backend)?;
    let conn = require_conn(&backend)?;

    let theme = settings.theme.trim().to_string();
    if !matches!(theme.as_str(), "system" | "light" | "dark") {
        return Err(coded("vault", "主题只能是 system / light / dark"));
    }
    if ![0, 1, 5, 10, 15, 30, 60].contains(&settings.auto_lock_minutes) {
        return Err(coded("vault", "自动锁定时间不在允许范围内"));
    }
    if ![0, 7, 30, 365].contains(&settings.update_check_interval_days) {
        return Err(coded("vault", "更新检查间隔不在允许范围内"));
    }
    if settings.last_update_check_ts < 0 {
        return Err(coded("vault", "更新时间戳非法"));
    }
    let language = settings
        .language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());

    let tx = conn
        .unchecked_transaction()
        .map_err(|err| coded("db", err.to_string()))?;
    db::meta_set(&tx, SETTING_LANGUAGE, language.unwrap_or("")).map_err(domain)?;
    db::meta_set(&tx, SETTING_THEME, &theme).map_err(domain)?;
    db::meta_set(
        &tx,
        SETTING_AUTO_LOCK,
        &settings.auto_lock_minutes.to_string(),
    )
    .map_err(domain)?;
    db::meta_set(
        &tx,
        SETTING_UPDATE_DAYS,
        &settings.update_check_interval_days.to_string(),
    )
    .map_err(domain)?;
    db::meta_set(
        &tx,
        SETTING_LAST_UPDATE,
        &settings.last_update_check_ts.to_string(),
    )
    .map_err(domain)?;
    tx.commit().map_err(|err| coded("db", err.to_string()))?;

    Ok(Settings {
        language: language.map(str::to_string),
        theme,
        auto_lock_minutes: settings.auto_lock_minutes,
        update_check_interval_days: settings.update_check_interval_days,
        last_update_check_ts: settings.last_update_check_ts,
    })
}

// ---------------------------------------------------------------------------
// Site icons (favicon cache)
// ---------------------------------------------------------------------------
//
// 图标只在**解锁后**、且用户开启「网站图标」时才抓（开关在 TSX 的偏好里，
// 这里不做判断）：UI 在列表稳定一段时间后调用 `fetch_site_icons`，一批几个
// 站点，抓到的字节写进库里的 `site_icons` 表。所有请求都直达条目自己的站点，
// 绝不经过第三方图标服务。

/// 图标有效期：站点换了图标，最多 90 天后会重新抓一次。
const ICON_TTL_MS: i64 = 90 * 24 * 60 * 60 * 1000;
/// 抓失败后的第一次重试间隔，之后按 2^n 退避。
const ICON_RETRY_MS: i64 = 24 * 60 * 60 * 1000;
/// 退避封顶：连续失败再多，也至少每个月再试一次。
const ICON_RETRY_MAX_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// 一批最多抓几个站点：让每批都在一两秒内完成，抓取始终让位于界面。
const ICON_BATCH_MAX: u32 = 20;

fn icon_retry_delay(fail_count: i64) -> i64 {
    let exponent = (fail_count - 1).clamp(0, 10) as u32;
    ICON_RETRY_MS
        .saturating_mul(1i64 << exponent)
        .min(ICON_RETRY_MAX_MS)
}

/// 下一批该抓的站点：`entries.url` 里出现过、缓存缺失/过期、且不在失败退避
/// 窗口内的主机。只读 `url` 一列，不含回收站条目。
fn pending_icon_sites(conn: &Connection, limit: usize) -> Result<Vec<icons::Site>, String> {
    let now = db::now_ms();
    let mut states: HashMap<String, db::SiteIconState> = HashMap::new();
    for state in db::site_icon_states(conn).map_err(domain)? {
        states.insert(state.host.clone(), state);
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut pending = Vec::new();
    for url in db::list_entry_urls(conn).map_err(domain)? {
        let Some(site) = icons::parse_site(&url) else {
            continue;
        };
        if !seen.insert(site.key.clone()) {
            continue;
        }
        let due = match states.get(&site.key) {
            None => true,
            Some(state) if state.has_icon => now.saturating_sub(state.fetched_at) >= ICON_TTL_MS,
            Some(state) => {
                now.saturating_sub(state.fetched_at) >= icon_retry_delay(state.fail_count)
            }
        };
        if due {
            pending.push(site);
        }
        if pending.len() >= limit {
            break;
        }
    }
    Ok(pending)
}

fn pending_icon_count(conn: &Connection) -> Result<u32, String> {
    Ok(pending_icon_sites(conn, usize::MAX)?.len() as u32)
}

/// 一个条目网址对应的缓存图标，编码成 `data:` URI；没有缓存时返回空串。
/// 返回空串而不是错误：图标缺失是常态，界面自己回退到内置图标。
fn site_icon_sync(url: String) -> Result<String, String> {
    let Some(site) = icons::parse_site(&url) else {
        return Ok(String::new());
    };
    let backend = backend()?;
    // 锁定时不读：图标只服务于列表，没有别的用途。
    if backend.session.is_none() {
        return Ok(String::new());
    }
    let conn = require_conn(&backend)?;
    let Some(row) = db::get_site_icon(conn, &site.key).map_err(domain)? else {
        return Ok(String::new());
    };
    // 老缓存里可能有「大画布 + 中间一小块图案」的 favicon（如支付宝），
    // 读取时顺手裁掉透明留白；TS 侧按 URL 缓存结果，不会每帧重做。
    let (mime, bytes) = match icons::trim_padding(&row.mime, &row.bytes) {
        Some(icon) => icon,
        None => (row.mime, row.bytes),
    };
    Ok(format!("data:{mime};base64,{}", B64.encode(bytes)))
}

/// 抓取并缓存最多 `limit` 个待抓站点。网络与解码都在 nsh 的阻塞线程池里跑，
/// 期间不占数据库锁；写库回到引擎线程，和别的原生调用同一套串行。
async fn fetch_site_icons_async(limit: u32) -> Result<IconFetchReport, String> {
    let batch = {
        let backend = backend()?;
        let _session = require_session(&backend)?;
        let conn = require_conn(&backend)?;
        let limit = limit.clamp(1, ICON_BATCH_MAX) as usize;
        pending_icon_sites(conn, limit)?
    };
    if batch.is_empty() {
        return Ok(IconFetchReport {
            fetched: 0,
            remaining: 0,
        });
    }

    let results = blocking(move || {
        let mut out = Vec::with_capacity(batch.len());
        for (index, site) in batch.into_iter().enumerate() {
            // 限速：站点之间留 250ms，避免一次解锁就把几十个站点打出去。
            if index > 0 {
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            let icon = icons::fetch(&site);
            out.push((site.key, icon));
        }
        out
    })
    .await
    .map_err(join_error)?;

    let mut fetched = 0u32;
    let remaining = {
        let backend = backend()?;
        let _session = require_session(&backend)?;
        let conn = require_conn(&backend)?;
        let now = db::now_ms();
        for (host, icon) in results {
            match icon {
                Some((mime, bytes)) => {
                    db::put_site_icon(conn, &host, &mime, &bytes, now).map_err(domain)?;
                    fetched += 1;
                }
                None => {
                    db::mark_site_icon_failed(conn, &host, now).map_err(domain)?;
                }
            }
        }
        // 老版本曾把 `fa` 这类裸词当主机名，失败后留下带退避计数的缓存行。
        // 抓取时顺手剔除；清理失败不影响本次结果，下次还会再试。
        let _ = db::prune_site_icons(conn, |host| icons::parse_site(host).is_some());
        pending_icon_count(conn)?
    };
    Ok(IconFetchReport { fetched, remaining })
}

fn clear_site_icons_sync() -> Result<u64, String> {
    let backend = backend()?;
    let _session = require_session(&backend)?;
    let conn = require_conn(&backend)?;
    db::clear_site_icons(conn).map_err(domain)
}

// ---------------------------------------------------------------------------
// Exported module functions
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 数据备份：加密压缩包（manifest + 加密的库 + 加密的配置）
// ---------------------------------------------------------------------------
//
// `mend.db` **不是整库加密**（标题/网址/分类是明文，见 docs/04），把裸库文件
// 塞进 zip 就上传网盘等于泄露「这台机器上有哪些账号」。这里复用 mend-core 的
// `.mendbak` 容器：XChaCha20-Poly1305 + 主密码派生的 KEK，把整库字节与配置
// 分别加密；zip 只是便于携带的容器，里面唯一明文是格式清单。
//
// 恢复时按库内 salt 判定「同一座库替换」还是「另一座库切换」：salt 是每库随机
// 16 字节，既在库 meta 里也在 .mendbak 头部，天然就是库的身份标识。
// 免主密码解锁的明文密钥**不进压缩包**——那等于把本机的解锁能力一起送走。

fn backup_location_path(data_dir: &Path) -> PathBuf {
    data_dir.join(BACKUP_LOCATION_FILE)
}

/// 上次备份的压缩包路径；没有记录或记录损坏时为 `None`。
fn read_last_backup(data_dir: &Path) -> Option<PathBuf> {
    let raw = fs::read_to_string(backup_location_path(data_dir)).ok()?;
    let value: serde_json::Value = serde_json::from_str(raw.trim()).ok()?;
    let path = value.get("path")?.as_str()?.trim().to_string();
    if path.is_empty() {
        return None;
    }
    Some(native_path(&PathBuf::from(path)))
}

fn write_last_backup(data_dir: &Path, path: &Path) -> Result<(), String> {
    let body = serde_json::json!({ "v": 1, "path": path.display().to_string() });
    let text = serde_json::to_string_pretty(&body)
        .map_err(|err| coded("vault", format!("序列化备份位置失败: {err}")))?;
    write_private_file(&backup_location_path(data_dir), text.as_bytes())
}

/// 上次备份的压缩包路径（未备份过时为空串），供设置页决定是否禁用「打开备份」。
pub fn last_backup_path() -> String {
    match backend() {
        Ok(backend) if !backend.data_dir.as_os_str().is_empty() => read_last_backup(&backend.data_dir)
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// 选备份压缩包的保存位置；取消时 `None`。
pub async fn pick_backup_save_path(
    title: String,
    button_label: String,
    start_dir: Option<String>,
    file_name: String,
) -> Result<Option<String>, String> {
    let mut dialog = SaveDialog::new().filter(FileFilter::new("Mend 备份压缩包", ["zip"]));
    if !file_name.trim().is_empty() {
        dialog = dialog.file_name(file_name);
    }
    if !button_label.trim().is_empty() {
        dialog = dialog.button_label(button_label);
    }
    if !title.trim().is_empty() {
        dialog = dialog.title(title);
    }
    if let Some(dir) = start_dir.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.directory(dir);
    }
    match pick_save_path(dialog).await {
        Ok(Some(path)) => Ok(Some(path.display().to_string())),
        Ok(None) => Ok(None),
        Err(err) => Err(coded("vault", format!("打开保存窗口失败: {err}"))),
    }
}

/// 选要恢复的备份压缩包；取消时 `None`。
pub async fn pick_backup_file(
    title: String,
    button_label: String,
    start_dir: Option<String>,
) -> Result<Option<String>, String> {
    let mut dialog = OpenDialog::files()
        .multiple(false)
        .filter(FileFilter::new("Mend 备份压缩包", ["zip"]));
    if !button_label.trim().is_empty() {
        dialog = dialog.button_label(button_label);
    }
    if !title.trim().is_empty() {
        dialog = dialog.title(title);
    }
    if let Some(dir) = start_dir.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.directory(dir);
    }
    match pick_paths(dialog).await {
        Ok(Some(paths)) => Ok(paths
            .into_iter()
            .next()
            .map(|path| path.display().to_string())),
        Ok(None) => Ok(None),
        Err(err) => Err(coded("vault", format!("打开文件选择窗口失败: {err}"))),
    }
}

/// 在系统文件管理器里定位上次备份的压缩包（选中文件）；所在目录不存在则报错。
pub async fn reveal_backup() -> Result<(), String> {
    let path = {
        let backend = backend()?;
        read_last_backup(&backend.data_dir)
    };
    let path = path.ok_or_else(|| coded("vault", "还没有备份记录，请先创建一次备份"))?;
    if path.exists() && spawn_revealer(&path).is_ok() {
        return Ok(());
    }
    if path.exists() && reveal_path(path.clone()).await.is_ok() {
        return Ok(());
    }
    let dir = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| coded("vault", "备份位置不合法"))?;
    if !dir.is_dir() {
        return Err(coded(
            "vault",
            format!("备份所在目录不存在: {}", dir.display()),
        ));
    }
    if spawn_opener(dir).is_ok() {
        return Ok(());
    }
    open_path(dir)
        .await
        .map_err(|err| coded("vault", format!("打开备份所在目录失败: {err}")))
}

/// 把当前库与偏好写成加密压缩包。
///
/// 主密码必须重新输入：KEK 只在解锁瞬间派生过一次，会话里只留 DEK；而且用它
/// 解包 DEK 成功也顺带验证了「密码确实属于当前库」，避免拿错密码备份出一堆
/// 自己解不开的文件。
fn create_backup_sync(path: String, password: String) -> Result<BackupInfo, String> {
    let target = native_path(&PathBuf::from(path.trim()));
    if target.as_os_str().is_empty() {
        return Err(coded("vault", "未指定备份位置"));
    }
    let parent = target
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .ok_or_else(|| coded("vault", format!("备份路径不合法: {}", target.display())))?
        .to_path_buf();
    if !parent.is_dir() {
        return Err(coded(
            "vault",
            format!("备份目录不存在: {}", parent.display()),
        ));
    }
    probe_writable(&parent, None).map_err(|err| rewrap_probe_error(err, "备份目录"))?;

    let (challenge, data_dir, db_path, salt, kdf) = {
        let mut backend = backend()?;
        ensure_unlocked(&mut backend)?;
        let conn = require_conn(&backend)?;
        let challenge = vault::challenge(conn).map_err(domain)?;
        let salt = challenge.salt();
        let kdf = challenge.kdf();
        (
            challenge,
            backend.data_dir.clone(),
            backend.db_path.display().to_string(),
            salt,
            kdf,
        )
    };

    // Argon2 + XChaCha20 解包，同时校验主密码确实属于当前库。
    let (kek, _keys) = challenge.solve_with_kek(&password).map_err(domain)?;

    // VACUUM INTO 生成一致快照；SQLite 自己写目标文件，不影响当前连接。
    let tmp_dir = data_dir.join(format!("backup-tmp-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&tmp_dir).map_err(|err| {
        coded(
            "vault",
            format!("创建临时备份目录失败 ({err}): {}", tmp_dir.display()),
        )
    })?;
    let snapshot = tmp_dir.join("snapshot.db");
    {
        let backend = backend()?;
        let conn = require_conn(&backend)?;
        db::snapshot_into(conn, &snapshot).map_err(domain)?;
    }
    let db_bytes = fs::read(&snapshot)
        .map_err(|err| coded("vault", format!("读取数据库快照失败: {err}")))?;
    let vault_blob = backup::export(&db_bytes, &*kek, &salt, kdf).map_err(domain)?;

    // 配置 = 解锁前就要用的偏好 + 库指针信息（原路径仅供换机时参考）。
    let config = serde_json::json!({
        "v": BACKUP_FORMAT,
        "preferences": load_preferences_sync()?,
        "dbPath": db_path,
        "dbFileName": Path::new(&db_path)
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default(),
        "salt": B64.encode(salt),
    });
    let config_blob = backup::export(config.to_string().as_bytes(), &*kek, &salt, kdf)
        .map_err(domain)?;
    let manifest = serde_json::json!({
        "v": BACKUP_FORMAT,
        "app": "com.mend.app",
        "createdAt": SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as i64)
            .unwrap_or(0),
    })
    .to_string();

    // 先写同目录临时文件再改名，避免中途失败留下半个压缩包。
    let temp_name = format!(
        ".{}.tmp-{}",
        target.file_name().unwrap_or_default().to_string_lossy(),
        Uuid::new_v4().simple()
    );
    let temp_zip = parent.join(temp_name);
    {
        let file = fs::File::create(&temp_zip).map_err(|err| {
            coded(
                "vault",
                format!("创建备份文件失败 ({err}): {}", temp_zip.display()),
            )
        })?;
        let mut zip = ZipWriter::new(file);
        let mut entry = |name: &str, bytes: &[u8]| -> Result<(), String> {
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            zip.start_file(name, options)
                .map_err(|err| coded("vault", format!("写入备份项 {name} 失败: {err}")))?;
            zip.write_all(bytes)
                .map_err(|err| coded("vault", format!("写入备份项 {name} 失败: {err}")))
        };
        entry(BACKUP_MANIFEST_FILE, manifest.as_bytes())?;
        entry(BACKUP_VAULT_FILE, &vault_blob)?;
        entry(BACKUP_CONFIG_FILE, &config_blob)?;
        zip.finish()
            .map_err(|err| coded("vault", format!("完成备份压缩包失败: {err}")))?;
    }
    if target.exists() {
        fs::remove_file(&target).map_err(|err| {
            coded(
                "vault",
                format!("覆盖旧备份失败 ({err}): {}", target.display()),
            )
        })?;
    }
    fs::rename(&temp_zip, &target).map_err(|err| {
        coded(
            "vault",
            format!("保存备份文件失败 ({err}): {}", target.display()),
        )
    })?;
    write_last_backup(&data_dir, &target)?;
    let size = fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
    let _ = fs::remove_dir_all(&tmp_dir);
    Ok(BackupInfo {
        path: target.display().to_string(),
        size,
    })
}

/// 恢复备份：整库替换或切换，随后回到未解锁状态让用户用备份的主密码解锁。
/// 异库恢复时新库文件名的 salt 前缀。必须用 URL-safe 字母表：标准 base64 含 `/`，
/// 前缀一旦撞上斜杠就会把文件名变成两级路径，写盘报 ENOENT（约 12% 概率的偶发恢复失败）。
fn restored_db_prefix(salt: &[u8]) -> String {
    format!("restored-{}-", &B64_URL.encode(salt)[..8])
}

fn restore_backup_sync(path: String, password: String) -> Result<RestoreInfo, String> {
    let source = native_path(&PathBuf::from(path.trim()));
    if !source.is_file() {
        return Err(coded(
            "vault",
            format!("备份文件不存在: {}", source.display()),
        ));
    }
    let archive_bytes = fs::read(&source)
        .map_err(|err| coded("vault", format!("读取备份失败: {err}")))?;

    let (manifest, vault_blob, config_blob) = {
        let mut archive = ZipArchive::new(Cursor::new(&archive_bytes))
            .map_err(|err| coded("vault", format!("备份压缩包无法打开: {err}")))?;
        let mut read_entry = |name: &str| -> Result<Vec<u8>, String> {
            let mut file = archive
                .by_name(name)
                .map_err(|_| coded("vault", format!("备份缺少 {name}，可能不是 Mend 备份")))?;
            let mut buffer = Vec::new();
            file.read_to_end(&mut buffer)
                .map_err(|err| coded("vault", format!("读取备份项 {name} 失败: {err}")))?;
            Ok(buffer)
        };
        (
            read_entry(BACKUP_MANIFEST_FILE)?,
            read_entry(BACKUP_VAULT_FILE)?,
            read_entry(BACKUP_CONFIG_FILE)?,
        )
    };
    let manifest: serde_json::Value = serde_json::from_slice(&manifest)
        .map_err(|_| coded("vault", "备份清单已损坏"))?;
    if manifest.get("v").and_then(|value| value.as_u64()) != Some(BACKUP_FORMAT as u64)
        || manifest.get("app").and_then(|value| value.as_str()) != Some("com.mend.app")
    {
        return Err(coded("vault", "备份格式不兼容，无法恢复"));
    }

    // 错密码/篡改在这里被 AEAD 拒绝。
    let db_bytes = backup::import(&vault_blob, &password).map_err(domain)?;
    let config_bytes = backup::import(&config_blob, &password).map_err(domain)?;
    if !db_bytes.starts_with(SQLITE_MAGIC) {
        return Err(coded("vault_not_db", "备份里的数据库无效"));
    }
    let config: serde_json::Value = serde_json::from_slice(&config_bytes)
        .map_err(|_| coded("vault", "备份里的配置已损坏"))?;
    let preferences_text = config
        .get("preferences")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    let original_name = config
        .get("dbFileName")
        .and_then(|value| value.as_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("mend-vault.menddb");

    let (data_dir, current_salt) = {
        let backend = backend()?;
        if backend.data_dir.as_os_str().is_empty() {
            return Err(coded("vault", "数据目录尚未就绪，请重启应用"));
        }
        let salt = match backend.conn.as_ref() {
            Some(conn) if db::is_initialized(conn).unwrap_or(false) => {
                vault::challenge(conn).ok().map(|challenge| challenge.salt())
            }
            _ => None,
        };
        (backend.data_dir.clone(), salt)
    };

    // 先在临时副本上校验库结构并读 salt：任何一步失败都不碰现库。
    let tmp_dir = data_dir.join(format!("restore-tmp-{}", Uuid::new_v4().simple()));
    fs::create_dir_all(&tmp_dir).map_err(|err| {
        coded(
            "vault",
            format!("创建临时恢复目录失败 ({err}): {}", tmp_dir.display()),
        )
    })?;
    let temp_db = tmp_dir.join("incoming.db");
    fs::write(&temp_db, &db_bytes)
        .map_err(|err| coded("vault", format!("写入临时数据库失败: {err}")))?;
    let incoming_salt = {
        let conn = db::open_and_migrate(&temp_db).map_err(domain)?;
        if !db::is_initialized(&conn).map_err(domain)? {
            return Err(coded("vault", "备份里的数据库尚未初始化"));
        }
        vault::challenge(&conn).map_err(domain)?.salt()
    };
    // 迁移可能改写了库，用迁移后的字节安装，避免恢复完又要迁一次。
    let install_bytes = fs::read(&temp_db)
        .map_err(|err| coded("vault", format!("读取临时数据库失败: {err}")))?;
    let switched = current_salt.map(|salt| salt != incoming_salt).unwrap_or(true);

    let target = if switched {
        // 异库切换：落到数据目录里的独立文件，避免覆盖同路径上现有的库。
        let safe_name: String = original_name
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        let prefix = restored_db_prefix(&incoming_salt);
        let mut candidate = data_dir.join(format!("{prefix}{safe_name}"));
        let mut serial = 2;
        while candidate.exists() {
            candidate = data_dir.join(format!("{prefix}{}-{safe_name}", serial));
            serial += 1;
        }
        candidate
    } else {
        let backend = backend()?;
        if backend.db_path.as_os_str().is_empty() {
            return Err(coded("vault", "当前库文件路径尚未就绪"));
        }
        backend.db_path.clone()
    };

    // 关连接、清会话密钥后再换文件；原文件改名为 .bak-<时间戳> 留底。
    {
        let mut backend = backend()?;
        backend.conn = None;
        backend.session = None;
    }
    let keep = if target.exists() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        let backup = PathBuf::from(format!("{}.bak-{stamp}", target.display()));
        fs::rename(&target, &backup)
            .map_err(|err| coded("vault", format!("保留原数据库失败: {err}")))?;
        Some(backup)
    } else {
        None
    };
    let temp_target = target.with_extension(format!(
        "new-{}",
        Uuid::new_v4().simple()
    ));
    let install = (|| -> Result<(), String> {
        fs::write(&temp_target, &install_bytes)
            .map_err(|err| coded("vault", format!("写入恢复的数据库失败: {err}")))?;
        if target.exists() {
            fs::remove_file(&target)
                .map_err(|err| coded("vault", format!("替换数据库失败: {err}")))?;
        }
        fs::rename(&temp_target, &target)
            .map_err(|err| coded("vault", format!("替换数据库失败: {err}")))?;
        if switched {
            write_located_vault(&data_dir, &target)?;
        }
        if !preferences_text.trim().is_empty() {
            write_private_file(&data_dir.join(PREFERENCES_FILE), preferences_text.as_bytes())?;
        }
        let mut backend = backend()?;
        backend.db_path = target.clone();
        ensure_conn(&mut backend)
    })();
    if let Err(err) = install {
        let _ = fs::remove_file(&temp_target);
        if let Some(backup) = keep.as_deref() {
            let _ = fs::remove_file(&target);
            let _ = fs::rename(backup, &target);
        }
        return Err(err);
    }
    let _ = fs::remove_dir_all(&tmp_dir);
    Ok(RestoreInfo {
        db_path: target.display().to_string(),
        switched,
    })
}

/// Argon2 派生、整库读写与 zip 打包阻塞线程池执行，UI 线程保持可绘制。
pub async fn create_backup(path: String, password: String) -> Result<BackupInfo, String> {
    blocking(move || create_backup_sync(path, password))
        .await
        .map_err(join_error)?
}

/// 恢复同样整段放到阻塞线程池：两次 Argon2 + 整库写盘。
pub async fn restore_backup(path: String, password: String) -> Result<RestoreInfo, String> {
    blocking(move || restore_backup_sync(path, password))
        .await
        .map_err(join_error)?
}

pub async fn init(data_dir: Option<String>) -> Result<VaultStatus, String> {
    // 系统代理 → 环境变量：必须在任何 fetch（检查更新）之前，见 system_proxy 模块注释。
    crate::system_proxy::apply();
    // 优先级：MEND_DATA_DIR（开发/测试硬覆盖）> 便携目录 > 宿主 dataDir。
    // `nsh dev` 宿主的 `process.dataDir` 按应用 id 落 `%APPDATA%\com.mend.app`，
    // 与正式包的 `%APPDATA%\mend` 不同；先采信宿主目录会让开发窗口读写正式库。
    let resolved = match env_data_dir_override() {
        Some(dir) => dir,
        None => match portable_data_dir() {
            // 便携目录是「随应用走」的独立库：不把整机正式库迁进来，
            // 否则拷走便携包时会带上别人的数据。用户要换库可在设置里自选。
            Some(dir) => dir,
            None => {
                let dir = resolve_data_dir(data_dir)?;
                // 只在实际启动时迁移：单测直接调 `init_sync` 传的临时目录不该把
                // 正式库（及其库文件指针）复制进测试环境。
                migrate_legacy_data_dir(&dir);
                dir
            }
        },
    };
    init_sync(Some(resolved.display().to_string()))
}

pub fn status() -> Result<VaultStatus, String> {
    status_sync()
}

pub async fn setup(master_password: String) -> Result<VaultStatus, String> {
    setup_async(master_password).await
}

pub async fn unlock(master_password: String) -> Result<VaultStatus, String> {
    unlock_async(master_password).await
}

pub fn lock() -> Result<(), String> {
    lock_sync()
}

pub async fn change_password(old_password: String, new_password: String) -> Result<(), String> {
    change_password_async(old_password, new_password).await
}

pub fn list_entries(filter: ListFilter) -> Result<Vec<EntrySummary>, String> {
    list_entries_sync(filter)
}

pub fn get_entry(id: String) -> Result<EntryView, String> {
    get_entry_sync(id)
}

pub fn create_entry(input: EntryInput) -> Result<EntryView, String> {
    create_entry_sync(input)
}

pub fn update_entry(id: String, input: EntryInput) -> Result<EntryView, String> {
    update_entry_sync(id, input)
}

pub fn set_favorite(id: String, favorite: bool) -> Result<EntrySummary, String> {
    set_favorite_sync(id, favorite)
}

pub fn delete_entry(id: String) -> Result<(), String> {
    delete_entry_sync(id)
}

pub fn restore_entry(id: String) -> Result<(), String> {
    restore_entry_sync(id)
}

pub fn purge_entry(id: String) -> Result<(), String> {
    purge_entry_sync(id)
}

pub fn purge_all_trash() -> Result<u64, String> {
    purge_all_trash_sync()
}

pub fn archive_entry(id: String) -> Result<(), String> {
    archive_entry_sync(id)
}

pub fn unarchive_entry(id: String) -> Result<(), String> {
    unarchive_entry_sync(id)
}

pub fn reorder_entries(ids: Vec<String>) -> Result<(), String> {
    reorder_entries_sync(ids)
}

pub fn list_categories() -> Result<Vec<Category>, String> {
    list_categories_sync()
}

pub fn create_category(input: CategoryInput) -> Result<Category, String> {
    create_category_sync(input)
}

pub fn update_category(id: String, input: CategoryInput) -> Result<Category, String> {
    update_category_sync(id, input)
}

pub fn delete_category(id: String) -> Result<(), String> {
    delete_category_sync(id)
}

pub fn reorder_categories(ids: Vec<String>) -> Result<(), String> {
    reorder_categories_sync(ids)
}

pub fn list_presets() -> Result<Vec<Preset>, String> {
    list_presets_sync()
}

pub fn create_preset(input: PresetInput) -> Result<Preset, String> {
    create_preset_sync(input)
}

pub fn update_preset(id: String, input: PresetInput) -> Result<Preset, String> {
    update_preset_sync(id, input)
}

pub fn delete_preset(id: String) -> Result<(), String> {
    delete_preset_sync(id)
}

pub fn reorder_presets(field_type: String, ids: Vec<String>) -> Result<(), String> {
    reorder_presets_sync(field_type, ids)
}

pub fn generate_password(options: GeneratorOptions) -> Result<String, String> {
    generate_password_sync(options)
}

pub fn get_settings() -> Result<Settings, String> {
    get_settings_sync()
}

pub fn save_settings(settings: Settings) -> Result<Settings, String> {
    save_settings_sync(settings)
}

/// 一个条目网址的缓存图标（`data:` URI，没有缓存时为空串）。
pub fn site_icon(url: String) -> Result<String, String> {
    site_icon_sync(url)
}

/// 抓取并缓存下一批站点图标；返回本批抓成几个、还剩几个待抓。
pub async fn fetch_site_icons(limit: u32) -> Result<IconFetchReport, String> {
    fetch_site_icons_async(limit).await
}

/// 清空图标缓存，返回删掉的行数。
pub fn clear_site_icons() -> Result<u64, String> {
    clear_site_icons_sync()
}

/// Switch to another vault file (`None` = the default one in the data
/// directory). Validates the file, records its path, reopens the connection,
/// and leaves the vault locked.
pub fn switch_vault(path: Option<String>) -> Result<VaultStatus, String> {
    switch_vault_sync(path)
}

/// 在系统文件管理器里定位**当前库文件**（桌面端的「在文件夹中显示」）。
///
/// 库本身就是完整数据，用户「备份」的实际动作就是把这个文件拷走，所以入口
/// 直接选中文件，而不是打开某个目录再让人自己找。首选自己起系统文件管理器：
/// nsh 的 `reveal_path`（`SHOpenFolderAndSelectItems`）在进程与 Explorer 完整性
/// 级别不一致时会返回 access denied，还会把 nsh 自己写 `storage.json` 的错误
/// 一起带上来。失败时才退回 nsh 的 `reveal_path` / `open_path`。
pub async fn reveal_vault_file() -> Result<(), String> {
    let file = {
        let backend = backend()?;
        backend.db_path.clone()
    };
    let dir = file
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .ok_or_else(|| coded("vault", "库文件位置尚未就绪"))?;
    if !dir.exists() {
        // 还没建库：把即将出现的位置建出来并打开，比报错有用。
        fs::create_dir_all(&dir).map_err(|err| {
            coded(
                "vault",
                format!("创建数据目录失败 ({err}): {}", dir.display()),
            )
        })?;
    }
    if spawn_revealer(&file).is_ok() {
        return Ok(());
    }
    if reveal_path(file.clone()).await.is_ok() {
        return Ok(());
    }
    if spawn_opener(&dir).is_ok() {
        return Ok(());
    }
    open_path(dir)
        .await
        .map_err(|err| coded("vault", format!("打开库文件所在目录失败: {err}")))
}

/// 在系统文件管理器里打开图标包目录（目录不存在时先建出来）。
/// 和库文件一样优先自己起文件管理器，避免 nsh 的 reveal/open 在部分
/// Windows 环境里因完整性级别或 storage.json 写入失败而报错。
pub async fn reveal_icon_packs_dir() -> Result<(), String> {
    let dir = {
        let backend = backend()?;
        backend.data_dir.join("icon-packs")
    };
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|err| {
            coded(
                "icon-pack",
                format!("创建图标目录失败 ({err}): {}", dir.display()),
            )
        })?;
    }
    if spawn_opener(&dir).is_ok() {
        return Ok(());
    }
    open_path(dir)
        .await
        .map_err(|err| coded("icon-pack", format!("打开图标目录失败: {err}")))
}

/// Whether the vault can be opened without asking for the master password.
pub fn device_unlock_enabled() -> Result<bool, String> {
    device_unlock_enabled_sync()
}

/// Turn the password-less unlock on: store the current session key next to the
/// database. The vault must be unlocked (the key comes from the session, so the
/// master password is never asked for twice).
pub fn enable_device_unlock() -> Result<bool, String> {
    enable_device_unlock_sync()
}

/// Turn it off again: delete the key file.
pub fn disable_device_unlock() -> Result<bool, String> {
    disable_device_unlock_sync()
}

/// Open the vault with the stored device key (no master password).
pub fn unlock_with_device_key() -> Result<VaultStatus, String> {
    unlock_with_device_key_sync()
}

/// Non-sensitive UI preferences as JSON (`""` when nothing was saved yet).
///
/// Prefer this over nsh's `Storage`: `Storage` writes `storage.json` into the
/// app data directory, which an app the system started with lower privileges
/// than that folder can never write (the write only reaches the log).
pub async fn load_preferences() -> Result<String, String> {
    load_preferences_sync()
}

pub fn save_preferences(json: String) -> Result<(), String> {
    save_preferences_sync(json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::{CategoryInput, EntryInput, GeneratorOptions, ListFilter, PresetInput};

    /// 后端是进程级单例；凡是要改它的用例必须串行。
    static BACKEND_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn input(title: &str, category: Option<String>) -> EntryInput {
        EntryInput {
            category_id: category,
            title: title.into(),
            url: Some("https://example.com".into()),
            username: "octocat".into(),
            password: "s3cret-value".into(),
            email: "octocat@example.com".into(),
            phone: "13800138000".into(),
            notes: "# hello".into(),
            favorite: false,
        }
    }

    #[test]
    fn diagnostic_log_appends_rotates_and_expires() {
        let base = std::env::temp_dir().join(format!("mend-log-{}", Uuid::new_v4()));
        let data = base.join("data");
        let log_dir = data.join(LOG_DIR);
        let date = "2026-01-01";
        let path = dated_log_path(&log_dir, date);

        append_log_in(&data, date, "- 2026-01-01 00:00:00 [INFO] [test] first line\n").unwrap();
        append_log_in(&data, date, "- 2026-01-01 00:00:01 [ERROR] [test] second line\n").unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(LOG_HEADER));
        assert!(text.contains("first line"));
        assert!(text.contains("second line"));

        // 把当前文件填满后再写一行：触发轮转，旧内容进 log-2026-01-01-1.md。
        fs::write(&path, vec![b'x'; LOG_MAX_BYTES as usize]).unwrap();
        append_log_in(&data, date, "- 2026-01-01 00:00:02 [ERROR] [test] after rotate\n").unwrap();
        let rotated = rotated_log_path(&log_dir, date, 1);
        assert!(rotated.exists());
        assert!(fs::read_to_string(&path).unwrap().contains("after rotate"));

        // 换一天写：新文件按日期命名，与旧文件并存。
        append_log_in(
            &data,
            "2026-01-02",
            "- 2026-01-02 00:00:00 [INFO] [test] next day\n",
        )
        .unwrap();
        let next_day = dated_log_path(&log_dir, "2026-01-02");
        assert!(fs::read_to_string(&next_day).unwrap().contains("next day"));
        assert!(valid_log_date(date));
        assert!(!valid_log_date("../2026-01-01"));

        // 用户自己放进 logs 目录的文件不能被清理误伤。
        let keep = log_dir.join("notes.txt");
        fs::write(&keep, b"keep me").unwrap();

        // 传未来时间模拟 31 天过期：日志文件全删，用户文件保留。
        cleanup_logs_in(
            &log_dir,
            SystemTime::now() + std::time::Duration::from_secs(31 * 86_400),
        );
        assert!(!path.exists());
        assert!(!rotated.exists());
        assert!(!next_day.exists());
        assert!(keep.exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn legacy_data_dir_is_copied_once_without_overwriting_new_files() {
        let base = std::env::temp_dir().join(format!("mend-migrate-{}", Uuid::new_v4()));
        let old_dir = base.join("com.mend.app");
        let new_dir = base.join("mend");
        fs::create_dir_all(old_dir.join("icon-packs")).unwrap();
        fs::create_dir_all(&new_dir).unwrap();
        fs::write(old_dir.join("mend.db"), b"old-vault").unwrap();
        fs::write(old_dir.join("preferences.json"), b"{\"lang\":\"zh-CN\"}").unwrap();
        fs::write(old_dir.join("icon-packs").join("pack.json"), b"[]").unwrap();
        fs::write(old_dir.join("custom.menddb"), b"user-vault").unwrap();
        write_located_vault(&old_dir, &old_dir.join("custom.menddb")).unwrap();
        let preferences = serde_json::json!({
            "language": "zh-CN",
            "recentVaults": [old_dir.join("custom.menddb").display().to_string()],
        });
        fs::write(old_dir.join("preferences.json"), preferences.to_string()).unwrap();
        let old_key = fnv1a64(&old_dir.join("custom.menddb").display().to_string().to_lowercase());
        fs::write(
            old_dir.join(format!("device-unlock-{old_key:016x}.key")),
            b"key",
        )
        .unwrap();
        fs::write(new_dir.join("storage.json"), b"host-owned").unwrap();

        migrate_legacy_data_dir_from(&old_dir, &new_dir);
        assert_eq!(fs::read(new_dir.join("mend.db")).unwrap(), b"old-vault");
        assert!(new_dir.join("icon-packs").join("pack.json").exists());
        assert_eq!(
            read_located_vault(&new_dir),
            Some(new_dir.join("custom.menddb"))
        );
        let updated: serde_json::Value =
            serde_json::from_slice(&fs::read(new_dir.join("preferences.json")).unwrap()).unwrap();
        assert_eq!(
            updated["recentVaults"][0],
            new_dir.join("custom.menddb").display().to_string()
        );
        let new_key = fnv1a64(&new_dir.join("custom.menddb").display().to_string().to_lowercase());
        assert!(new_dir.join(format!("device-unlock-{new_key:016x}.key")).exists());
        assert_eq!(
            fs::read(new_dir.join("storage.json")).unwrap(),
            b"host-owned"
        );

        // 库已存在时不再迁移，避免旧数据反向覆盖用户正在用的新库。
        fs::write(new_dir.join("mend.db"), b"new-vault").unwrap();
        fs::write(old_dir.join("mend.db"), b"older-vault").unwrap();
        migrate_legacy_data_dir_from(&old_dir, &new_dir);
        assert_eq!(fs::read(new_dir.join("mend.db")).unwrap(), b"new-vault");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn portable_data_dir_requires_existing_data_folder() {
        let base = std::env::temp_dir().join(format!("mend-portable-{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        // 没有 data/：安装版场景，返回 None，走宿主数据目录。
        assert_eq!(portable_data_dir_from(&base), None);

        // data/ 是文件而不是目录：同样不认，避免误触发便携模式。
        fs::write(base.join("data"), b"not a dir").unwrap();
        assert_eq!(portable_data_dir_from(&base), None);
        fs::remove_file(base.join("data")).unwrap();

        // 真正的 data/ 目录：返回规范化后的路径。
        fs::create_dir_all(base.join("data")).unwrap();
        let expected = native_path(&base.join("data"));
        assert_eq!(portable_data_dir_from(&base), Some(expected));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn native_path_removes_forward_slashes_on_windows() {
        // nsh.json 的 dataDir 用正斜杠，展开后是混合分隔符；规范成反斜杠后
        // explorer.exe 才不会把 "/AppData/..." 误当命令行开关而打开「文档」。
        let mixed = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Users\me/AppData/Roaming/mend")
        } else {
            PathBuf::from("/home/me/AppData/Roaming/mend")
        };
        let normalized = native_path(&mixed);
        if cfg!(target_os = "windows") {
            assert_eq!(normalized, PathBuf::from(r"C:\Users\me\AppData\Roaming\mend"));
        } else {
            assert_eq!(normalized, mixed);
        }
    }

    #[test]
    fn write_probe_accepts_writable_dir_and_flags_unwritable_one() {
        let dir = std::env::temp_dir().join(format!("mend-native-probe-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        assert!(ensure_writable_data_dir(&dir, &dir.join("mend.db")).is_ok());
        assert!(!fs::read_dir(&dir).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".mend-write-probe-")
        }));

        // A path that is not a writable directory must surface the dedicated
        // code, never a raw SQLite "readonly database" message.
        let blocker = dir.join("not-a-directory");
        fs::write(&blocker, b"x").unwrap();
        let err = ensure_writable_data_dir(&blocker, &blocker.join("mend.db")).unwrap_err();
        assert!(err.starts_with("db_readonly|"), "{err}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn adapter_flow_end_to_end() {
        let _guard = BACKEND_TEST_LOCK.lock().unwrap_or_else(|err| err.into_inner());
        let dir = std::env::temp_dir().join(format!("mend-native-test-{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let password = "adapter-password-1234";

        let status = init_sync(Some(dir.display().to_string())).unwrap();
        assert!(!status.initialized);
        setup_sync(password.into()).unwrap();

        let category = create_category_sync(CategoryInput {
            name: "Work".into(),
            color: Some("#2563EB".into()),
            icon: Some("briefcase".into()),
        })
        .unwrap();

        let entry = create_entry_sync(input("GitHub", Some(category.id.clone()))).unwrap();
        assert_eq!(entry.username, "octocat");

        let all = list_entries_sync(ListFilter {
            bucket: "all".into(),
            category_id: None,
            keyword: None,
        })
        .unwrap();
        assert_eq!(all.len(), 1);

        let searched = list_entries_sync(ListFilter {
            bucket: "all".into(),
            category_id: None,
            keyword: Some("octocat".into()),
        })
        .unwrap();
        assert_eq!(searched.len(), 1);

        let favorited = set_favorite_sync(entry.id.clone(), true).unwrap();
        assert!(favorited.favorite);

        archive_entry_sync(entry.id.clone()).unwrap();
        assert_eq!(
            list_entries_sync(ListFilter {
                bucket: "archive".into(),
                category_id: None,
                keyword: None,
            })
            .unwrap()
            .len(),
            1
        );
        unarchive_entry_sync(entry.id.clone()).unwrap();

        delete_entry_sync(entry.id.clone()).unwrap();
        assert_eq!(
            list_entries_sync(ListFilter {
                bucket: "trash".into(),
                category_id: None,
                keyword: None,
            })
            .unwrap()
            .len(),
            1
        );
        restore_entry_sync(entry.id.clone()).unwrap();
        delete_entry_sync(entry.id.clone()).unwrap();
        purge_entry_sync(entry.id.clone()).unwrap();

        let preset = create_preset_sync(PresetInput {
            field_type: "email".into(),
            label: "Work".into(),
            value: "octocat@example.com".into(),
        })
        .unwrap();
        assert_eq!(list_presets_sync().unwrap().len(), 1);
        update_preset_sync(
            preset.id.clone(),
            PresetInput {
                field_type: "email".into(),
                label: "Work 2".into(),
                value: "octocat+2@example.com".into(),
            },
        )
        .unwrap();

        // 预设去重：同类型同值、说明不同仍算重复，创建直接返回已有那条。
        let duplicate = create_preset_sync(PresetInput {
            field_type: "email".into(),
            label: "Another note".into(),
            value: "  octocat+2@example.com  ".into(),
        })
        .unwrap();
        assert_eq!(duplicate.id, preset.id);
        assert_eq!(list_presets_sync().unwrap().len(), 1);

        // 不同类型同值不算重复。
        let other = create_preset_sync(PresetInput {
            field_type: "username".into(),
            label: "".into(),
            value: "octocat+2@example.com".into(),
        })
        .unwrap();
        assert_eq!(list_presets_sync().unwrap().len(), 2);

        // 编辑成已存在的值：保留正在编辑的这条，删掉旧重复项。
        let merged = update_preset_sync(
            other.id.clone(),
            PresetInput {
                field_type: "email".into(),
                label: "Merged".into(),
                value: "octocat+2@example.com".into(),
            },
        )
        .unwrap();
        assert_eq!(merged.id, other.id);
        let list = list_presets_sync().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, other.id);
        delete_preset_sync(list[0].id.clone()).unwrap();

        let generated = generate_password_sync(GeneratorOptions {
            length: 20,
            uppercase: true,
            lowercase: true,
            digits: true,
            symbols: true,
            exclude_ambiguous: false,
        })
        .unwrap();
        assert_eq!(generated.chars().count(), 20);

        // 免主密码解锁：开启后锁定仍能打开，关掉立刻失效。
        assert!(!device_unlock_enabled_sync().unwrap());
        enable_device_unlock_sync().unwrap();
        assert!(device_unlock_enabled_sync().unwrap());
        lock_sync().unwrap();
        assert!(unlock_with_device_key_sync().unwrap().unlocked);
        disable_device_unlock_sync().unwrap();
        assert!(!device_unlock_enabled_sync().unwrap());
        lock_sync().unwrap();
        assert!(
            unlock_with_device_key_sync().is_err(),
            "关闭后不得免密码解锁"
        );

        // 偏好文件：默认空串，写入后可读回。
        assert_eq!(load_preferences_sync().unwrap(), "");
        save_preferences_sync("{\"language\":\"zh-CN\"}".into()).unwrap();
        assert_eq!(load_preferences_sync().unwrap(), "{\"language\":\"zh-CN\"}");

        // --- 库文件位置：自选文件、切换、拒绝非库文件、切回默认 ---
        // 下面要验证「切回默认库数据还在」：先解锁留一条条目。
        unlock_sync(password.into()).unwrap();
        create_entry_sync(input("Before switch", Some(category.id.clone()))).unwrap();

        let second = dir.join("second.menddb");
        let switched = switch_vault_sync(Some(second.display().to_string())).unwrap();
        assert!(!switched.initialized, "新文件应是一座空库");
        assert!(!switched.unlocked, "切换后必须锁定");
        assert_eq!(switched.db_path, second.display().to_string());
        assert_eq!(
            read_located_vault(&dir).unwrap().display().to_string(),
            second.display().to_string()
        );

        // 新库与旧库的数据互不干扰。
        setup_sync(password.into()).unwrap();
        assert!(
            list_entries_sync(ListFilter {
                bucket: "all".into(),
                category_id: None,
                keyword: None,
            })
            .unwrap()
            .is_empty()
        );

        // 误选非数据库文件必须被挡住，且不改动当前库。
        let bogus = dir.join("not-a-vault.menddb");
        fs::write(&bogus, b"\x89PNG\r\n\x1a\nnot a database").unwrap();
        let err = switch_vault_sync(Some(bogus.display().to_string())).unwrap_err();
        assert!(err.starts_with("vault_not_db|"), "{err}");
        assert_eq!(status_sync().unwrap().db_path, second.display().to_string());

        // 切回默认库：原数据还在，只是需要重新解锁。
        let back = switch_vault_sync(None).unwrap();
        assert!(back.initialized);
        assert!(!back.unlocked);
        assert_eq!(back.db_path, db::db_file_path(&dir).display().to_string());
        assert!(read_located_vault(&dir).is_none(), "恢复默认应删掉位置指针");
        unlock_sync(password.into()).unwrap();
        assert_eq!(
            list_entries_sync(ListFilter {
                bucket: "all".into(),
                category_id: None,
                keyword: None,
            })
            .unwrap()
            .len(),
            1
        );

        // 免密码解锁的密钥按库区分：在默认库上开启后，切到第二座库应当仍是
        //「未开启」，切回来则原钥匙还在（否则来回切库会把方便功能反复作废）。
        enable_device_unlock_sync().unwrap();
        assert!(device_unlock_enabled_sync().unwrap());
        switch_vault_sync(Some(second.display().to_string())).unwrap();
        assert!(
            !device_unlock_enabled_sync().unwrap(),
            "第二座库没有开过免密码解锁"
        );
        switch_vault_sync(None).unwrap();
        assert!(
            device_unlock_enabled_sync().unwrap(),
            "切回默认库后原钥匙仍应存在"
        );
        disable_device_unlock_sync().unwrap();

        let _ = fs::remove_dir_all(&dir);
    }

    /// 备份压缩包必须整库加密（明文标题/网址不能出现在 zip 里），恢复要能
    /// 同库替换、异库切换，并且恢复后回到锁定态。
    #[test]
    fn backup_archive_roundtrip() {
        let _guard = BACKEND_TEST_LOCK.lock().unwrap_or_else(|err| err.into_inner());
        let dir = std::env::temp_dir().join(format!("mend-backup-test-{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let password = "backup-password-1234";

        init_sync(Some(dir.display().to_string())).unwrap();
        setup_sync(password.into()).unwrap();
        let entry = create_entry_sync(input("Archive me", None)).unwrap();
        save_preferences_sync(r#"{"theme":"dark"}"#.into()).unwrap();

        let archive = dir.join("Mend-backup.zip");
        let info = create_backup_sync(archive.display().to_string(), password.into()).unwrap();
        assert_eq!(info.path, archive.display().to_string());
        assert!(info.size > 0);
        assert_eq!(last_backup_path(), archive.display().to_string());
        let raw = fs::read(&archive).unwrap();
        assert!(
            !raw.windows("Archive me".len())
                .any(|window| window == b"Archive me"),
            "压缩包里不得出现条目标题明文"
        );
        assert!(
            !raw.windows(b"https://example.com".len())
                .any(|window| window == b"https://example.com"),
            "压缩包里不得出现网址明文"
        );

        // 错密码不得动现库。
        assert!(
            restore_backup_sync(archive.display().to_string(), "wrong-password".into()).is_err()
        );
        let all = ListFilter {
            bucket: "all".into(),
            category_id: None,
            keyword: None,
        };
        assert_eq!(list_entries_sync(all.clone()).unwrap().len(), 1);

        // 改一条数据，再恢复 → 同一座库原地替换。
        update_entry_sync(entry.id.clone(), input("Changed after backup", None)).unwrap();
        let restored = restore_backup_sync(archive.display().to_string(), password.into()).unwrap();
        assert!(!restored.switched, "同一座库应原地替换");
        assert_eq!(load_preferences_sync().unwrap(), r#"{"theme":"dark"}"#);
        assert!(!status_sync().unwrap().unlocked, "恢复后应回到锁定态");
        unlock_sync(password.into()).unwrap();
        let list = list_entries_sync(all.clone()).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "Archive me");
        assert_eq!(get_entry_sync(entry.id.clone()).unwrap().title, "Archive me");

        // 换到另一座库再恢复 → 切换成备份里的库。
        let other = std::env::temp_dir().join(format!("mend-backup-other-{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&other);
        fs::create_dir_all(&other).unwrap();
        init_sync(Some(other.display().to_string())).unwrap();
        setup_sync("other-password-1234".into()).unwrap();
        let switched = restore_backup_sync(archive.display().to_string(), password.into()).unwrap();
        assert!(switched.switched, "另一座库应切换而不是替换");
        assert!(
            Path::new(&switched.db_path).starts_with(&other),
            "切换后的库应落在当前数据目录"
        );
        unlock_sync(password.into()).unwrap();
        assert_eq!(list_entries_sync(all).unwrap()[0].title, "Archive me");

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&other);
    }

    #[test]
    fn restored_db_filename_is_path_safe() {
        // 标准 base64 前缀含 '/' 的 salt（CI 上 backup_archive_roundtrip 偶发
        // ENOENT 的真实样本）：文件名里不能出现路径分隔符，否则恢复写盘失败。
        let salt: [u8; 16] = [
            0x55, 0x16, 0x2d, 0xfd, 0x2b, 0xb0, 0xbb, 0x49, 0xa2, 0x92, 0xd0, 0x46, 0xb5, 0x3a,
            0xe7, 0x58,
        ];
        assert!(B64.encode(salt).starts_with("VRYt/Suw"));
        let prefix = restored_db_prefix(&salt);
        assert_eq!(prefix, "restored-VRYt_Suw-");
        assert!(!prefix.contains('/'), "恢复文件名前缀不得含路径分隔符");
        assert!(!prefix.contains('\\'), "恢复文件名前缀不得含路径分隔符");
    }

    #[test]
    fn stage_package_reaches_launcher_updates_dir() {
        // nsh 的 JS updater 与打包启动器读的是两个不同的 updates 目录，
        // 这里验证投递函数把包搬到启动器那一份并清掉数据目录里的副本。
        let base = std::env::temp_dir().join(format!("mend-stage-{}", Uuid::new_v4()));
        let data = base.join("data");
        let support = base.join("support");
        let from = data.join(UPDATES_DIR);
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join(NEXT_PACKAGE_FILE), b"verified-package").unwrap();

        assert!(stage_package_for_launch_in(&data, &support).unwrap());
        assert_eq!(
            fs::read(support.join(APP_ID).join(UPDATES_DIR).join(NEXT_PACKAGE_FILE)).unwrap(),
            b"verified-package"
        );
        assert!(!from.join(NEXT_PACKAGE_FILE).exists());

        // 没有包时是空操作；重复调用也不能凭空造包。
        assert!(!stage_package_for_launch_in(&data, &support).unwrap());
        let _ = fs::remove_dir_all(&base);
    }
}
