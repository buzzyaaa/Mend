import { appInfo, signal } from 'nsh'
import { Application } from 'nsh/desktop'
import { t } from 'nsh/i18n'
import {
  checkForPackage,
  checkForUpdate,
  downloadPackage,
  downloadUpdate,
  installAndRestart,
  runningPackage,
  shellInfo,
  type AppUpdate,
  type PackageUpdate,
} from 'nsh/updater'

import { formatBytes } from './format'
import { logError, logInfo, logWarn } from './log'
import * as native from './native'
import {
  clearPackageReadyInstall,
  clearPendingUpdate,
  markPackageReadyInstall,
  markPendingUpdate,
  markUpdateChecked,
  preferences,
} from './preferences'
import {
  activePage,
  idleMs,
  toast,
  updatePromptOpen,
  updateTarget,
  type UpdateTarget,
} from './state'

export interface UpdateState {
  busy: boolean
  progress: number
  package: PackageUpdate | null
  app: AppUpdate | null
  error: string
}

export const updateBusy = signal(false)
export const updateProgress = signal(0)
export const updatePackage = signal<PackageUpdate | null>(null)
export const updateApp = signal<AppUpdate | null>(null)
export const updateError = signal('')
/** 手动检查完成且没有更新：设置页据此显示「已是最新版本」，而不只靠 toast。 */
export const updateUpToDate = signal(false)
/** 下载/安装阶段：确认弹窗关闭后，底部悬浮进度条用它显示状态。 */
export const updateRunning = signal(false)
export const updateStage = signal<'download' | 'install'>('download')
/** 数据目录里已有完整下载、校验通过的代码包（updates/next.nshpkg）：
 *  为 true 时安装不再重新下载，直接重启应用。 */
export const updatePackageReady = signal(false)

/** 下载失败自动重试的次数（每次都从头下载：运行时的更新器不支持断点续传，
 *  中断的半成品文件会被它删除；自动重试至少免去用户手动点重来）。 */
const DOWNLOAD_ATTEMPTS = 3
/** 进入安装阶段后允许的最长等待：`installAndRestart` 的成功路径 promise
 *  永不 resolve（进程要退出），`Application.restart()` 也不返回；若安装或
 *  重启在系统层卡住，没有这个看门狗 UI 就永远停在「安装中」。 */
const INSTALL_WATCHDOG_MS = 45_000
/** 启动后不立即请求更新：等用户连续 3 分钟没有操作再检查。
 *  应用回到前台会重置空闲计时，避免用户切回来时被弹窗打断。 */
export const STARTUP_IDLE_DELAY_MS = 3 * 60_000
const IDLE_POLL_MS = 10_000

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 更新清单里的 notes 是整份 CHANGELOG，弹窗只该展示目标版本那一节。
 *  匹配 `## [0.7.7] - 日期` / `## 0.7.7` / `# v0.7.7` 等写法；找不到目标
 *  版本时退回第一处版本标题（清单里的最新节），完全没有版本标题则原文返回。 */
const VERSION_HEADING =
  /^(#{1,6})\s+\[?(?:v)?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)\]?(?:\s+[-–]\s+.*)?$/
const MARKDOWN_HEADING = /^(#{1,6})\s+/

export function latestVersionNotes(
  notes: string | null | undefined,
  version?: string | null,
): string {
  const text = (notes ?? '').trim()
  if (!text) return ''

  const lines = text.split(/\r?\n/)
  const headings = lines.map((line) => {
    const raw = line.trim()
    return {
      level: MARKDOWN_HEADING.exec(raw)?.[1].length ?? 0,
      version: VERSION_HEADING.exec(raw)?.[2] ?? '',
    }
  })

  const wanted = (version ?? '').trim().replace(/^v/i, '')
  let start = headings.findIndex((item) => item.version === wanted)
  if (start < 0) start = headings.findIndex((item) => item.version !== '')
  if (start < 0) return text

  let end = lines.length
  for (let i = start + 1; i < headings.length; i += 1) {
    const item = headings[i]
    // 下一个版本标题，或同级/更高级的普通标题，都意味着这一节结束。
    // `#### Changed` 之类的子标题要保留，所以只比较小于等于起始层级。
    if (item.version !== '' || (item.level > 0 && item.level <= headings[start].level)) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').trim()
}

/** 问原生侧：数据目录里是否已有校验通过的代码包在等下次启动。
 *  失败（表未初始化、目录定位不到）一律按「没有」处理，不影响其它流程。 */
export function detectReadyPackage(): void {
  try {
    updatePackageReady.set(native.checkPackageReady())
  } catch {
    updatePackageReady.set(false)
  }
}

export function hasUpdate(): boolean {
  return updatePackage() !== null || updateApp() !== null
}

export function resetUpdateState(): void {
  updatePromptOpen.set(false)
  updateTarget.set(null)
  updateBusy.set(false)
  updateProgress.set(0)
  updatePackage.set(null)
  updateApp.set(null)
  updateError.set('')
  updateUpToDate.set(false)
  updateRunning.set(false)
  updateStage.set('download')
  updatePackageReady.set(false)
}

/** 离开设置页时清掉上次手动检查的结果，避免「已是最新版本」残留到下次进入；
 *  正在后台下载/安装时不能打断，也不动更新确认弹窗依赖的 package/app。 */
export function clearUpdateCheckResult(): void {
  if (updateRunning()) return
  updateUpToDate.set(false)
  updateError.set('')
}

export function openUpdatePrompt(target: UpdateTarget): void {
  if (updateBusy() || updateRunning()) return
  if (target === 'package' && !updatePackage()) return
  if (target === 'app' && !updateApp()) return
  updateTarget.set(target)
  updatePromptOpen.set(true)
}

export function closeUpdatePrompt(): void {
  updatePromptOpen.set(false)
  updateTarget.set(null)
}

/** 运行的是 OTA 代码包，但其构建号高于已安装外壳——说明外壳落后了。
 *
 *  OTA 只换代码不换外壳；此时若继续优先推 OTA 包，外壳永远追不上，依赖
 *  新原生层的能力（如 0.6.3 的开机自启）会一直不可用。检查更新时应改推
 *  整包，让用户一次性把外壳升上来。 */
export function isShellOutdated(
  runningBuild: number | null | undefined,
  shellBuild: number | null | undefined,
): boolean {
  if (runningBuild == null) return false
  return (shellBuild ?? 0) < runningBuild
}

export function shellOutdated(): boolean {
  const running = runningPackage()
  if (!running) return false
  return isShellOutdated(running.build, shellInfo().build ?? appInfo().build)
}

/** 代码已经通过 OTA 升到最新（或更新），只剩整包外壳落后时，checkForUpdate
 *  仍会返回一条 shell=true 的「更新」——它带来的只是新运行时/原生外壳，
 *  不是新的应用代码。
 *
 *  0.6.19 OTA 后的误报就出在这里：标题栏已是 0.6.19（runningPackage），
 *  启动检查却把这条 shell-only 更新当成「发现新版本 0.6.19」弹出，同时
 *  上次 OTA 下载完成留下的 pending 标记没清，又多出一条「上次的更新没有
 *  完成」。这类更新不能在启动时弹窗，且必须顺手清掉 pending。 */
export function isShellOnlyUpdate(app: AppUpdate | null): boolean {
  return app?.shell === true
}

/** OTA 代码包相对「当前运行代码的 build」最多允许领先多少。
 *
 *  OTA 只换代码不换宿主，包运行在宿主的授权之下；capabilities / 新模块 /
 *  native 层变更都必须整包重载。发布侧门禁已保证相邻版本兼容，但如果用户
 *  跳过了中间的整包升级（例如停在 0.6.16 宿主、直接收到 0.6.19 的代码包），
 *  宿主能力可能落后于新代码 → 启动时崩（0.6.17 事故）。
 *
 *  基准取 runningPackage().build ?? shellInfo().build：连续 OTA 的用户由
 *  shellOutdated() 处理，这里主要防「一直在跑整包、却跳版收到 OTA」的情况。
 *  发布侧门禁与这道客户端保护是两道独立的防线，缺一不可。 */
export const MAX_OTA_BUILD_GAP = 1

export function isPackageSkipTooLarge(
  packageBuild: number | null | undefined,
  currentBuild: number | null | undefined,
): boolean {
  if (packageBuild == null || currentBuild == null) return false
  return packageBuild - currentBuild > MAX_OTA_BUILD_GAP
}

/** 当前运行代码的 build：优先 OTA 代码包，否则整包外壳。 */
function runningBuild(): number | null {
  return runningPackage()?.build ?? shellInfo().build ?? appInfo().build ?? null
}

/** OTA 是否可用：排除外壳落后与跳版两种情况，其余交给 nsh 的签名/运行时校验。 */
function packageAllowed(pkg: { build: number } | null): boolean {
  if (!pkg) return false
  if (shellOutdated()) return false
  return !isPackageSkipTooLarge(pkg.build, runningBuild())
}

/** Check for an OTA package first, then for a whole-app update. */
export async function checkForUpdates(): Promise<void> {
  if (updateBusy()) return
  // 离线模式：连一次请求都不发，也不显示「已是最新版本」这类误导结果。
  if (preferences().offline) {
    toast(t('update.offlineSkipped'), 'info')
    return
  }
  detectReadyPackage()
  updateBusy.set(true)
  updateError.set('')
  updateProgress.set(0)
  updatePackage.set(null)
  updateApp.set(null)
  updateUpToDate.set(false)
  try {
    // 外壳落后或跳版时跳过 OTA 包、直接查整包：前者原生层追不上，后者宿主
    // 能力可能落后于新代码（0.6.17 事故）。
    const found = await checkForPackage()
    const packageUpdate = packageAllowed(found) ? found : null
    if (packageUpdate) {
      logInfo(
        'update',
        `package available version=${packageUpdate.version} build=${packageUpdate.build}`,
      )
      updatePackage.set(packageUpdate)
    } else {
      const app = await checkForUpdate()
      updateApp.set(app)
      if (!app) {
        logInfo('update', 'manual check: up to date')
        updateUpToDate.set(true)
        toast(t('update.upToDate'), 'info')
        // 确认已最新：待更新记录与「已装过旧包」的防循环标记都可以清了。
        clearPendingUpdate()
        clearPackageReadyInstall()
      } else if (isShellOnlyUpdate(app)) {
        // 代码已是最新，只有外壳落后：这不是用户要的「新版本」，只是在
        // 设置页提供整包升级入口（更新外壳），同样清掉 OTA 残留标记。
        clearPendingUpdate()
        clearPackageReadyInstall()
      }
    }
  } catch (error) {
    logError('update', `manual check failed: ${messageOf(error)}`)
    updateError.set(t('update.failed', { message: messageOf(error) }))
  } finally {
    updateBusy.set(false)
  }
}

/** 是否还要等空闲窗口：启动后一律等连续 3 分钟无操作，包括续接未完成的更新。
 *  之前「续装」旁路会跳过等待，导致安装失败后的每一次启动都立刻弹框。 */
export function shouldWaitForIdle(idleTimeMs: number): boolean {
  return idleTimeMs < STARTUP_IDLE_DELAY_MS
}

/** 轮询等待「连续 N 毫秒没有操作」；用户一有动作，计时由 touchActivity 重置。 */
function waitForIdle(thresholdMs: number): Promise<void> {
  if (idleMs() >= thresholdMs) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (idleMs() < thresholdMs) return
      clearInterval(timer)
      resolve()
    }, IDLE_POLL_MS)
  })
}

/** 启动时静默检查更新：按偏好里的频率节流，发现新版本才弹更新确认弹窗。
 *  与设置页的「立即检查」不同——这里不弹「已是最新版本」，不打扰日常启动。
 *
 *  启动后一律先等连续 3 分钟无操作再发请求，避免一进来就抢网/弹窗；
 *  「续接上次未完成的更新」只跳过频率节流（每次启动都查），但仍然等空闲：
 *  1. 数据目录里已有校验通过的代码包（上次下载完但没重启成功）——确认
 *     仍有新版本后弹安装弹窗，点确认即可安装，不用重新下载；
 *  2. 偏好里记着的待更新版本（上次下载完成但重启失败/被手动关闭）——
 *     只要该版本仍然可用就重新弹窗。 */
export async function checkForUpdatesOnStartup(): Promise<void> {
  // 开发/测试运行不检查：updater 在这类环境直接返回 null，且测试替身可能
  // 制造假更新弹窗干扰用例；生产包才真正请求。
  if (appInfo().development) return
  if (preferences().offline) return

  detectReadyPackage()
  const {
    updateCheckIntervalDays: days,
    lastUpdateCheckTs: last,
    pendingUpdateVersion: pending,
  } = preferences()
  const resume =
    pending !== '' || (updatePackageReady() && preferences().packageReadyInstallTs === 0)
  // last === 0 表示从未检查过，必定检查一次；days === 0 表示每次启动都查。
  if (!resume && last > 0 && days > 0 && Date.now() - last < days * 86_400_000) return

  // 不在启动瞬间发请求：包括续装在内的所有路径都等 3 分钟空闲。
  if (shouldWaitForIdle(idleMs())) await waitForIdle(STARTUP_IDLE_DELAY_MS)

  let target: UpdateTarget | null = null
  try {
    // 外壳落后或跳版时跳过 OTA 包、直接查整包：前者原生层追不上，后者宿主
    // 能力可能落后于新代码（0.6.17 事故）。
    const found = await checkForPackage()
    const pkg = packageAllowed(found) ? found : null
    if (pkg) {
      updatePackage.set(pkg)
      target = 'package'
    } else {
      const app = await checkForUpdate()
      if (app) {
        updateApp.set(app)
        // 代码已经是最新（OTA 到位），只有外壳落后：这类「更新」只在设置页
        // 提供整包入口，启动不弹确认框——否则刚 OTA 完的用户会以为没升成功。
        if (!isShellOnlyUpdate(app)) target = 'app'
      }
    }
    // 只有真正完成了检查才记时间：网络失败时下次启动还可重试。
    markUpdateChecked()
    // 检查确认已最新 / 只剩外壳落后：待更新记录与防循环标记都可以清了。
    // 前者是「没有更新」，后者是「代码已更新」，都不是未完成的安装。
    if (!target || isShellOnlyUpdate(updateApp())) {
      clearPendingUpdate()
      clearPackageReadyInstall()
    }
  } catch (error) {
    // 启动检查失败静默：不弹 toast、不阻断启动，但落盘供「设置-关于」排查。
    logError('update', `startup check failed: ${messageOf(error)}`)
    return
  }
  if (target) openUpdatePrompt(target)
}

function progressOf(received: number, total?: number | null): number {
  if (!total) return 0
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)))
}

/** 确认弹窗点「立即更新」：关掉弹窗和设置页，把下载/安装交给底部悬浮进度条。
 *
 *  代码包已在本地校验通过（updatePackageReady）时不重新下载，直接重启安装；
 *  下载失败自动重试；安装阶段有看门狗，重启卡住时给出明确报错而不是永远
 *  停在「安装中」。 */
export async function startUpdate(): Promise<void> {
  const target = updateTarget()
  if (!target || updateBusy() || updateRunning()) return
  // 更新包下载同样属于外部请求，离线模式下直接拒绝。
  if (preferences().offline) {
    toast(t('update.offlineSkipped'), 'info')
    return
  }
  const packageUpdate = target === 'package' ? updatePackage() : null
  const appUpdate = target === 'app' ? updateApp() : null
  if (!packageUpdate && !appUpdate) return
  // 已有校验通过的代码包：直接安装不重新下载。只走一次——装过之后版本
  // 仍未变（防循环标记非 0）说明启动器拒绝了那个包，这次回退为重新下载。
  const installReady =
    packageUpdate !== null && updatePackageReady() && preferences().packageReadyInstallTs === 0

  logInfo('update', `start target=${target} readyPackage=${installReady}`)
  updateRunning.set(true)
  updateStage.set('download')
  updateBusy.set(true)
  updateError.set('')
  updateProgress.set(0)
  closeUpdatePrompt()
  activePage.set('entries')

  const onProgress = (event: { received: number; total?: number | null }) => {
    updateProgress.set(progressOf(event.received, event.total))
  }

  // 安装阶段看门狗：installAndRestart 成功路径的 promise 永不 resolve（进程退出），
  // Application.restart() 也不返回；安装或重启被系统卡住时只能靠它把 UI 救回来。
  let watchdog: ReturnType<typeof setTimeout> | null = null
  const clearWatchdog = () => {
    if (watchdog) {
      clearTimeout(watchdog)
      watchdog = null
    }
  }

  try {
    if (installReady) {
      // 记下这次直接安装：若重启后版本没变（旧包被启动器拒绝），下次
      // 启动不再跳过下载，回退为正常重新下载。
      markPackageReadyInstall()
      updateProgress.set(100)
    } else {
      // 下载失败自动重试：运行时失败时会清掉半成品文件，每次重试从零开始。
      let attempts = 0
      for (let attempt = 1; ; attempt++) {
        attempts = attempt
        try {
          updateProgress.set(0)
          if (packageUpdate) {
            await downloadPackage(onProgress)
          } else if (appUpdate) {
            await downloadUpdate(onProgress)
          }
          break
        } catch (error) {
          logWarn('update', `download attempt ${attempt} failed: ${messageOf(error)}`)
          if (attempt >= DOWNLOAD_ATTEMPTS) throw error
        }
      }
      logInfo('update', `download completed after ${attempts} attempt(s)`)
      // 下载已完成、接下来可能重启失败（卡住或用户手动关闭）：记下版本，
      // 下次启动跳过检查频率节流，立即重新弹窗把更新续上。
      markPendingUpdate(packageUpdate ? packageUpdate.version : (appUpdate as AppUpdate).version)
      updateProgress.set(100)
    }
    updateStage.set('install')
    watchdog = setTimeout(() => {
      if (!updateRunning()) return
      logError('update', `install watchdog timed out after ${INSTALL_WATCHDOG_MS}ms`)
      const message = t('update.installStuck')
      updateError.set(message)
      toast(message, 'error')
      updateRunning.set(false)
      updateBusy.set(false)
      updateStage.set('download')
    }, INSTALL_WATCHDOG_MS)
    logInfo('update', `installing target=${target}`)
    if (packageUpdate) {
      // nsh 0.7.2 的 updater 写 dataDir/updates，启动器却从系统支持目录读。
      // 投递失败就不重启，避免又回到「重启后仍是旧代码、再弹同一个框」。
      const staged = native.stagePackageForLaunch()
      logInfo('update', `package staged=${staged}`)
      if (!staged) {
        throw new Error(t('update.stageFailed'))
      }
      // 不能再调 restartToPackage()：它在重启前检查 dataDir/updates/next.nshpkg，
      // 而上面的投递已经把该文件移进了启动器目录，必然报「nothing is downloaded」。
      // 包已在启动器目录就位，直接重启，由启动器在下次启动时应用它。
      Application.restart()
      logInfo('update', 'restart requested via Application.restart()')
    } else if (appUpdate) {
      await installAndRestart()
    }
    // 成功路径不会走到这里：应用随重启退出，promise 永不 resolve。
  } catch (error) {
    logError('update', `failed target=${target} stage=${updateStage()} detail=${messageOf(error)}`)
    const message = t('update.failed', { message: messageOf(error) })
    updateError.set(message)
    toast(message, 'error')
  } finally {
    clearWatchdog()
    updateRunning.set(false)
    updateStage.set('download')
    updateBusy.set(false)
  }
}

export function packageSizeLabel(value: PackageUpdate): string {
  return value.size ? formatBytes(value.size) : ''
}
