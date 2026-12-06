// The only place the UI touches the native vault. The generated module is
// `mend/native`; its TypeScript declarations live in `.nsh/types`.
import { Vault } from 'mend/native'

import type {
  BackupInfo,
  Category,
  CategoryInput,
  EntryInput,
  EntrySummary,
  EntryView,
  GeneratorOptions,
  IconFetchReport,
  ListFilter,
  Preset,
  PresetInput,
  RestoreInfo,
  VaultStatus,
} from './types'

/** `process.dataDir` is the per-app directory nsh gives us. Passing it
 * explicitly keeps the old Tauri data directory (`%APPDATA%\com.mend.app`)
 * as the single source of truth on every platform. */
export function initVault(): Promise<VaultStatus> {
  const dir = typeof process !== 'undefined' ? process.dataDir : null
  return Vault.init(dir ?? null)
}

export function status(): VaultStatus {
  return Vault.status()
}

export function setup(masterPassword: string): Promise<VaultStatus> {
  return Vault.setup(masterPassword)
}

export function unlock(masterPassword: string): Promise<VaultStatus> {
  return Vault.unlock(masterPassword)
}

export function lock(): void {
  return Vault.lock()
}

export function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  return Vault.changePassword(oldPassword, newPassword)
}

export function listEntries(filter: ListFilter): EntrySummary[] {
  return Vault.listEntries(filter)
}

export function getEntry(id: string): EntryView {
  return Vault.getEntry(id)
}

export function createEntry(input: EntryInput): EntryView {
  return Vault.createEntry(input)
}

export function updateEntry(id: string, input: EntryInput): EntryView {
  return Vault.updateEntry(id, input)
}

export function setFavorite(id: string, favorite: boolean): EntrySummary {
  return Vault.setFavorite(id, favorite)
}

export function deleteEntry(id: string): void {
  return Vault.deleteEntry(id)
}

export function restoreEntry(id: string): void {
  return Vault.restoreEntry(id)
}

export function purgeEntry(id: string): void {
  return Vault.purgeEntry(id)
}

export function purgeAllTrash(): number {
  return Vault.purgeAllTrash()
}

export function archiveEntry(id: string): void {
  return Vault.archiveEntry(id)
}

export function unarchiveEntry(id: string): void {
  return Vault.unarchiveEntry(id)
}

export function reorderEntries(ids: string[]): void {
  return Vault.reorderEntries(ids)
}

export function listCategories(): Category[] {
  return Vault.listCategories()
}

export function createCategory(input: CategoryInput): Category {
  return Vault.createCategory(input)
}

export function updateCategory(id: string, input: CategoryInput): Category {
  return Vault.updateCategory(id, input)
}

export function deleteCategory(id: string): void {
  return Vault.deleteCategory(id)
}

export function reorderCategories(ids: string[]): void {
  return Vault.reorderCategories(ids)
}

export function listPresets(): Preset[] {
  return Vault.listPresets()
}

export function createPreset(input: PresetInput): Preset {
  return Vault.createPreset(input)
}

export function updatePreset(id: string, input: PresetInput): Preset {
  return Vault.updatePreset(id, input)
}

export function deletePreset(id: string): void {
  return Vault.deletePreset(id)
}

/** Persist a manual order for presets of one field type (sort_order only). */
export function reorderPresets(fieldType: string, ids: string[]): void {
  return Vault.reorderPresets(fieldType, ids)
}

export function generatePassword(options: GeneratorOptions): string {
  return Vault.generatePassword(options)
}

/** 切换当前使用的库文件；`null` = 回到数据目录里的默认库。
 *  切换会锁定库（清掉会话密钥），调用方随后应重新走一次启动流程。 */
export function switchVault(path: string | null): VaultStatus {
  return Vault.switchVault(path)
}

/** 系统「打开文件」对话框选一个已存在的库文件；取消时 `null`。 */
export function pickVaultFile(
  title: string,
  buttonLabel: string,
  startDir: string | null,
): Promise<string | null> {
  return Vault.pickVaultFile(title, buttonLabel, startDir)
}

/** 系统「保存文件」对话框指定新库文件的位置；取消时 `null`。
 *  只返回路径，真正建库发生在设置主密码时。 */
export function pickNewVaultFile(
  title: string,
  buttonLabel: string,
  startDir: string | null,
  fileName: string | null,
): Promise<string | null> {
  return Vault.pickNewVaultFile(title, buttonLabel, startDir, fileName)
}

/** 在系统文件管理器里定位当前库文件（选中该文件）。 */
export function revealVaultFile(): Promise<void> {
  return Vault.revealVaultFile()
}

/** 在系统文件管理器里打开已下载图标包所在目录（不存在则先创建）。 */
export function revealIconPacksDir(): Promise<void> {
  return Vault.revealIconPacksDir()
}

/** 免主密码解锁是否已开启。 */
export function deviceUnlockEnabled(): boolean {
  return Vault.deviceUnlockEnabled()
}

/** 打开免主密码解锁（把当前会话密钥存到数据目录）。 */
export function enableDeviceUnlock(): boolean {
  return Vault.enableDeviceUnlock()
}

/** 关闭免主密码解锁（删除密钥文件）。 */
export function disableDeviceUnlock(): boolean {
  return Vault.disableDeviceUnlock()
}

/** 用已保存的密钥解锁，不询问主密码。 */
export function unlockWithDeviceKey(): VaultStatus {
  return Vault.unlockWithDeviceKey()
}

/** 非敏感 UI 偏好的 JSON，未保存过时为空串。 */
export function loadPreferences(): Promise<string> {
  return Vault.loadPreferences()
}

export function savePreferences(json: string): void {
  Vault.savePreferences(json)
}

/** 当前外壳是否提供开机自启的原生方法。
 *
 *  OTA 代码包只替换前端代码，不换外壳；老外壳（如 0.6.2）里没有 0.6.3 新增的
 *  `autoStartEnabled` / `setAutoStart`，直接调用会抛「不是函数」。UI 用它判断
 *  要不要显示/禁用开关，boot 校准也据此跳过。 */
export function autoStartAvailable(): boolean {
  return typeof Vault.autoStartEnabled === 'function' && typeof Vault.setAutoStart === 'function'
}

/** 是否已在系统登录项里注册开机自启（桌面端之外恒为 false）。 */
export function autoStartEnabled(): boolean {
  return Vault.autoStartEnabled()
}

/** 增删系统登录项；返回实际写入的状态，供偏好同步。 */
export function setAutoStart(enabled: boolean): boolean {
  return Vault.setAutoStart(enabled)
}

/** 数据目录里是否已有完整下载、校验通过的代码包（updates/next.nshpkg）
 *  在等下次启动应用；有则 UI 可以直接安装，不用重新下载。 */
export function checkPackageReady(): boolean {
  return Vault.checkPackageReady()
}

/** 把已校验的 OTA 包投递到打包启动器实际读取的更新目录。
 *  nsh 0.7.2 的 JS updater 写 `dataDir/updates`，启动器却读
 *  `%APPDATA%/<app id>/updates`；不投递的话每次重启都看不到包。 */
export function stagePackageForLaunch(): boolean {
  return Vault.stagePackageForLaunch()
}

/** 本地日期 `YYYY-MM-DD`：日志按天分文件，文件名一眼能看出是哪天。 */
function logDate(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 追加一行诊断日志（格式由 lib/log 负责）。日志失败一律吞掉，绝不影响业务。 */
export function writeLog(line: string): void {
  try {
    Vault.writeLog(logDate(), line)
  } catch {
    // 数据目录尚未就绪 / 磁盘不可写时静默丢弃：日志是诊断设施，不是业务前置条件。
  }
}

/** 当天诊断日志的绝对路径（用于界面提示）。 */
export function logFilePath(): string {
  return Vault.logFilePath(logDate())
}

/** 用系统默认文本程序打开当天的诊断日志。 */
export function openLogFile(): Promise<void> {
  return Vault.openLogFile(logDate())
}

/** 条目网址对应的缓存站点图标（`data:` URI）；没有时为空串。
 *  同步、不联网：图标由原生侧的 `fetchSiteIcons` 抓回并缓存进库。 */
export function siteIcon(url: string): string {
  return Vault.siteIcon(url)
}

/** 抓取并缓存下一批站点图标（网络与解码都在原生侧的阻塞线程）。 */
export function fetchSiteIcons(limit: number): Promise<IconFetchReport> {
  return Vault.fetchSiteIcons(limit)
}

/** 清空图标缓存，返回删掉的行数。 */
export function clearSiteIcons(): number {
  return Vault.clearSiteIcons()
}

// --- 数据备份：压缩包里的库与配置均以主密码派生的密钥加密 -----------------

/** 上次备份的压缩包路径；未备份过时为空串。 */
export function lastBackupPath(): string {
  return Vault.lastBackupPath()
}

/** 系统保存对话框选压缩包位置；取消时 `null`。 */
export function pickBackupSavePath(
  title: string,
  buttonLabel: string,
  startDir: string | null,
  fileName: string,
): Promise<string | null> {
  return Vault.pickBackupSavePath(title, buttonLabel, startDir, fileName)
}

/** 系统打开对话框选要恢复的压缩包；取消时 `null`。 */
export function pickBackupFile(
  title: string,
  buttonLabel: string,
  startDir: string | null,
): Promise<string | null> {
  return Vault.pickBackupFile(title, buttonLabel, startDir)
}

/** 写入加密备份压缩包。 */
export function createBackup(path: string, password: string): Promise<BackupInfo> {
  return Vault.createBackup(path, password)
}

/** 在系统文件管理器里定位上次备份的压缩包。 */
export function revealBackup(): Promise<void> {
  return Vault.revealBackup()
}

/** 恢复压缩包：同库替换 / 异库切换，结束后库处于锁定状态。 */
export function restoreBackup(path: string, password: string): Promise<RestoreInfo> {
  return Vault.restoreBackup(path, password)
}
