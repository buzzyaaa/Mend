import {
  appInfo,
  cleanup,
  computed,
  effect,
  platform,
  Scroll,
  signal,
  Text,
  token,
  View,
  windowSize,
} from 'nsh'
import { Slider } from 'nsh/base'
import type { Bounds, ScrollEvent, ScrollRef, ViewRef } from 'nsh'
import { t } from 'nsh/i18n'
import { runningPackage, shellInfo } from 'nsh/updater'

import { errorText } from '../lib/errors'
import { logInfo } from '../lib/log'
import { PANEL_METRICS } from '../lib/panel-metrics'
import {
  downloadIconPack,
  ICON_PACKS,
  iconPackStatus,
  refreshIconPackStatuses,
  type IconPackSource,
} from '../lib/icon-packs'
import type { ThemeMode } from '../lib/types'
import {
  checkForUpdates,
  isShellOnlyUpdate,
  isShellOutdated,
  openUpdatePrompt,
  updateApp,
  updateBusy,
  updateError,
  updatePackage,
  updateUpToDate,
} from '../lib/update'
import {
  authBusy,
  backupPath,
  changeMasterPassword,
  confirm,
  copyText,
  createDataBackup,
  deviceUnlockOn,
  openDataBackup,
  openExternal,
  pickExistingVaultFile,
  pickNewVaultFile,
  refreshBackupPath,
  restoreDataBackup,
  setDeviceUnlock,
  settingsSectionRequest,
  showError,
  status,
  switchToVaultFile,
  toast,
  toggleOfflineMode,
  useDefaultVaultFile,
  type SettingsSection,
} from '../lib/state'
import {
  forgetVault,
  LAYOUT_SCALE_MAX,
  LAYOUT_SCALE_MIN,
  LAYOUT_SCALE_STEP,
  LANGUAGES,
  logicalWidth,
  preferences,
  setAutoLockMinutes,
  setAutoStart,
  setCloseMinimizeToTray,
  setLanguage,
  setLayoutScale,
  setGradientBackground,
  setSiteIcons,
  setTheme,
  setUpdateCheckIntervalDays,
} from '../lib/preferences'
import { clearSiteIcons, startSiteIconFetch, stopSiteIconFetch } from '../lib/site-icons-cache'
import * as native from '../lib/native'

import {
  Badge,
  CardHeader,
  Field,
  PasswordField,
  SelectField,
  SettingsCard,
  SoftButton,
  SwitchField,
  WarningBanner,
} from './ui'
import { Icon, type IconName } from './Icon'
import { LiquidGlass } from './LiquidGlass'

const AUTO_LOCK_OPTIONS = [0, 1, 5, 10, 15, 30, 60]
const UPDATE_INTERVAL_OPTIONS = [0, 7, 30, 365]

/** 最近库只显示文件名，完整路径在下方小字与 tooltip 里可读。 */
function baseName(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return cut >= 0 ? path.slice(cut + 1) : path
}

/** 「关于」里的外链：整张卡都是点击区，图标只作平台识别。 */
const ABOUT_LINKS: ReadonlyArray<{ key: string; icon: IconName; url: string }> = [
  { key: 'github', icon: 'github', url: 'https://github.com/buzzyaaa/Mend' },
  { key: 'cnb', icon: 'cnb', url: 'https://cnb.cool/smybxg/Mend' },
]

/** 主题卡选项：数据驱动渲染，后续加主题只需追加一项并补一个预览画法。 */
const THEME_CHOICES: ReadonlyArray<{
  value: ThemeMode
  titleKey: string
  preview: 'light' | 'dark' | 'system'
}> = [
  { value: 'light', titleKey: 'settings.themeLight', preview: 'light' },
  { value: 'dark', titleKey: 'settings.themeDark', preview: 'dark' },
  { value: 'system', titleKey: 'settings.themeSystem', preview: 'system' },
]

/** 设置页分区表：子导航与内容锚点都由此生成。
 *  以后加分区只需在这里追加一项，并在 Scroll 里放一个带 anchor 的 View。 */
const SECTIONS = [
  { key: 'update', titleKey: 'update.title', icon: 'refresh' },
  { key: 'appearance', titleKey: 'settings.appearance', icon: 'palette' },
  { key: 'security', titleKey: 'settings.security', icon: 'shield' },
  { key: 'vault', titleKey: 'vault.sectionTitle', icon: 'database' },
  { key: 'backup', titleKey: 'backup.sectionTitle', icon: 'archive' },
  { key: 'icons', titleKey: 'iconPack.title', icon: 'grid' },
  { key: 'about', titleKey: 'about.title', icon: 'info' },
] as const satisfies ReadonlyArray<{ key: SettingsSection; titleKey: string; icon: IconName }>
type SectionKey = SettingsSection

const ICON_PACK_SOURCES: readonly IconPackSource[] = ['github', 'cnb']

/** 布局断点（按窗口可用宽度，而非屏幕分辨率）：
 *  - < 600：手机，单页滚动 + 全宽控件，应用导航在底部（MainScreen）。
 *  - 600–999：窄窗口/小平板，同样单页滚动，不设快速导航。
 *  - ≥ 1000：完整子导航（图标 + 文案）+ 锚点滚动。
 *  - ≥ 1100：外观卡显示装饰画（字段统一纵向，不再双列）。
 *  - ≥ 2560：4K，内容限宽居中，不再横向扩张。 */
const PHONE_MAX = 600
const FULL_NAV_MIN = 1000
const TWO_COL_MIN = 1100
const FOUR_K_MIN = 2560

/** 设置页所有下拉/输入框/主操作按钮的统一宽度（手机全宽）。 */
const CONTROL_WIDTH_CLASS = 'w-[240px]'

/** 设置页：占据主内容区，由应用导航进入/离开。
 *  ≥1000 是「子导航 + 锚点滚动内容」；更窄的窗口与移动端单页滚动，无快速导航。 */
export function SettingsPage() {
  /** 「关于」里的诊断日志入口：在系统文件管理器中打开日志目录，失败给出可读提示。 */
  async function openLog(): Promise<void> {
    logInfo('app', 'open diagnostics log directory')
    try {
      await native.openLogsDir()
    } catch (error) {
      showError(error, t('about.openLog'))
    }
  }

  const oldPassword = signal('')
  const newPassword = signal('')
  const confirmPassword = signal('')
  const passwordError = signal('')
  const passwordBusy = signal(false)
  /** 备份/恢复共用的主密码输入框：压缩包用主密码派生的密钥整库加密。 */
  const backupPassword = signal('')
  const backupError = signal('')
  const backupBusy = signal(false)

  const phone = computed(() => platform.idiom === 'phone' || windowSize().width < PHONE_MAX)
  // 快速导航只留在宽桌面：小屏与移动端单页滚动，不再有任何设置内导航。
  const fullNav = computed(() => platform.idiom !== 'phone' && windowSize().width >= FULL_NAV_MIN)
  const showArt = computed(() => !phone() && windowSize().width >= TWO_COL_MIN)
  const controlClass = computed(() => (phone() ? 'w-full' : CONTROL_WIDTH_CLASS))

  // 图标包状态是本地文件查询，进入设置时刷新一次即可；下载按钮会自行更新。
  void refreshIconPackStatuses()
  // 上次备份位置同样只是本地文件查询，进入设置时同步一次。
  refreshBackupPath()

  // 锚点滚动状态：滚动容器 ref + 各分区顶部偏移 + 当前可见分区。
  let scrollRef: ScrollRef | null = null
  const anchors: Partial<Record<SectionKey, ViewRef>> = {}
  const anchorTops = signal<Partial<Record<SectionKey, number>>>({})
  const activeSection = signal<SectionKey>('update')
  // 点击导航触发程序化滚动期间，暂时不让 onScroll 抢走高亮。
  const programmaticScroll = { value: false }
  let scrollTarget: SectionKey | null = null
  let scrollUnlockTimer: ReturnType<typeof setTimeout> | null = null
  // 点导航后 600ms 内离开设置页时，别让兜底定时器再写已销毁 owner 的 signal。
  cleanup(() => {
    if (scrollUnlockTimer !== null) clearTimeout(scrollUnlockTimer)
  })

  function anchorRef(key: SectionKey) {
    return (ref: ViewRef | null) => {
      if (ref) anchors[key] = ref
    }
  }

  function onAnchorLayout(key: SectionKey, e: { bounds: Bounds }) {
    anchorTops.set({ ...anchorTops(), [key]: e.bounds.origin.y })
  }

  let viewportHeight = 720

  function onScroll(e: ScrollEvent) {
    viewportHeight = e.size.height
    if (programmaticScroll.value) return
    syncActiveSection(e.offset.y, viewportHeight, e.contentSize.height)
  }

  /** 依锚点偏移判定当前分区；判定线放在视口中部，反映「当前正看着哪个分区」。
   *  触顶/触底时首尾分区可能不足半屏、判定线够不到，直接高亮对应端点。
   *  触底判定只在真能滚动时成立：内容不足一屏的高视口下任何滚动事件都会满足触底条件。 */
  function syncActiveSection(offsetY: number, height: number, contentHeight: number) {
    const first = SECTIONS[0].key
    const last = SECTIONS[SECTIONS.length - 1].key
    if (offsetY <= 8) {
      if (activeSection() !== first) activeSection.set(first)
      return
    }
    if (contentHeight > height + 8 && offsetY + height >= contentHeight - 8) {
      if (activeSection() !== last) activeSection.set(last)
      return
    }
    let current: SectionKey = SECTIONS[0].key
    const mid = offsetY + height * 0.5
    for (const section of SECTIONS) {
      const top = anchorTops()[section.key]
      if (top !== undefined && top <= mid) current = section.key
    }
    if (current !== activeSection()) activeSection.set(current)
  }

  /** 导航点击是「意图」：目标分区靠尾部时滚动会被夹到触底，几何判定（触底/中线）
   *  与意图不符。程序化滚动期间完全不做判定，结束后直接收敛到目标分区；
   *  用定时器兜底解锁，onScrollEnd 缺失或早到都不会让高亮同步挂起或抢跑。 */
  function beginProgrammaticScroll(key: SectionKey) {
    programmaticScroll.value = true
    scrollTarget = key
    activeSection.set(key)
    if (scrollUnlockTimer !== null) clearTimeout(scrollUnlockTimer)
    scrollUnlockTimer = setTimeout(() => {
      scrollUnlockTimer = null
      programmaticScroll.value = false
      if (scrollTarget) activeSection.set(scrollTarget)
      scrollTarget = null
    }, 600)
  }

  function scrollToSection(key: SectionKey) {
    beginProgrammaticScroll(key)
    const top = anchorTops()[key]
    if (top !== undefined && scrollRef) {
      scrollRef.scrollTo({ y: Math.max(0, top - 16), animated: true })
    } else {
      anchors[key]?.reveal({ vertical: 'start', animated: true })
    }
  }

  // 从分类弹窗等外部入口跳来时消费一次请求，等首帧布局完成再滚到目标分区。
  effect(() => {
    const request = settingsSectionRequest()
    if (!request || request.consumed) return
    request.consumed = true
    const frame = requestAnimationFrame(() => scrollToSection(request.section))
    cleanup(() => cancelAnimationFrame(frame))
  })

  effect(() => {
    try {
      deviceUnlockOn.set(native.deviceUnlockEnabled())
    } catch {
      deviceUnlockOn.set(false)
    }
  })

  // OTA 代码包只换前端、不换外壳：老外壳没有开机自启的原生方法，开关禁用。
  // 纯 typeof 探测、非 signal，在组件里求值一次即可。
  const autoStartReady = native.autoStartAvailable()

  /** 开机自启：原生写系统登录项成功后才更新偏好；失败保留旧状态并提示。 */
  function toggleAutoStart(next: boolean) {
    if (!autoStartReady) return
    try {
      const actual = native.setAutoStart(next)
      setAutoStart(actual)
      toast(actual ? t('settings.autoStartOn') : t('settings.autoStartOff'))
    } catch (error) {
      showError(error)
    }
  }

  /** 免主密码解锁是「降低安全性换方便」的开关：开之前必须显式确认。 */
  function toggleDeviceUnlock(next: boolean) {
    if (!next) {
      void setDeviceUnlock(false)
      return
    }
    confirm.set({
      title: t('settings.deviceUnlock'),
      message: t('settings.deviceUnlockConfirm'),
      confirmLabel: t('settings.deviceUnlockEnable'),
      destructive: true,
      onConfirm: async () => {
        await setDeviceUnlock(true)
      },
    })
  }

  async function changePassword() {
    if (passwordBusy()) return
    passwordError.set('')
    if (!newPassword() || newPassword().length < 4) {
      passwordError.set(t('settings.passwordTooShort'))
      return
    }
    if (newPassword() !== confirmPassword()) {
      passwordError.set(t('settings.passwordMismatch'))
      return
    }
    passwordBusy.set(true)
    try {
      await changeMasterPassword(oldPassword(), newPassword())
      oldPassword.set('')
      newPassword.set('')
      confirmPassword.set('')
    } catch (cause) {
      passwordError.set(errorText(cause))
    } finally {
      passwordBusy.set(false)
    }
  }

  /** 库文件就是完整数据：直接选中它，用户拷走即可备份。 */
  async function reveal() {
    try {
      await native.revealVaultFile()
    } catch (cause) {
      showError(cause)
    }
  }

  /** 只移除「最近使用」里的引用，绝不删除硬盘上的库文件。 */
  function removeRecent(path: string) {
    forgetVault(path)
    toast(t('vault.removeRecentHint'), 'info', 5000)
  }

  /** 打开图标包目录，方便查看或删除已下载的完整包。 */
  async function revealIconPacks() {
    try {
      await native.revealIconPacksDir()
    } catch (cause) {
      showError(cause)
    }
  }

  /** 备份：压缩包里的整库与配置都以主密码派生的密钥加密。 */
  async function backupNow() {
    if (backupBusy()) return
    if (!backupPassword()) {
      backupError.set(t('backup.passwordRequired'))
      return
    }
    backupError.set('')
    const password = backupPassword()
    backupBusy.set(true)
    try {
      await createDataBackup(password)
      backupPassword.set('')
    } catch (cause) {
      showError(cause)
    } finally {
      backupBusy.set(false)
    }
  }

  /** 「打开备份」定位上次备份的压缩包，让用户自己找到网盘/U 盘里的那份。 */
  async function openBackup() {
    try {
      await openDataBackup()
    } catch (cause) {
      showError(cause)
    }
  }

  /** 恢复会整库替换（或切换）并清空当前会话，必须显式确认。 */
  function requestRestore() {
    if (backupBusy()) return
    if (!backupPassword()) {
      backupError.set(t('backup.passwordRequired'))
      return
    }
    const password = backupPassword()
    // 确认弹窗是独立窗口层，恢复成功后设置页会随锁定一起卸载，先清掉输入框。
    backupPassword.set('')
    backupError.set('')
    confirm.set({
      title: t('backup.restore'),
      message: t('backup.restoreConfirm'),
      confirmLabel: t('backup.restore'),
      destructive: true,
      onCancel: () => backupPassword.set(password),
      onConfirm: async () => {
        backupBusy.set(true)
        try {
          await restoreDataBackup(password)
        } catch (cause) {
          showError(cause)
        } finally {
          backupBusy.set(false)
        }
      },
    })
  }

  const navRow = (section: (typeof SECTIONS)[number]) => {
    const active = () => activeSection() === section.key
    return (
      <View
        testID={`settings-nav-${section.key}`}
        class={
          'flex-row items-center gap-2 rounded-lg px-2.5 py-2 ' +
          (active() ? 'bg-primary/10' : 'hover:bg-accent active:opacity-70')
        }
        role="button"
        onPress={() => scrollToSection(section.key)}
        accessibilityLabel={t(section.titleKey)}
      >
        <Icon
          name={section.icon}
          size={15}
          color={token(active() ? 'primary' : 'muted-foreground')}
        />
        <Text
          testID={`settings-nav-text-${section.key}`}
          class={'text-xs ' + (active() ? 'font-medium text-primary' : 'text-muted-foreground')}
        >
          {t(section.titleKey)}
        </Text>
      </View>
    )
  }

  return (
    <View class={'min-h-0 flex-1 ' + (phone() ? 'flex-col' : 'flex-row')}>
      {/* 设置子导航：只负责设置页内跳转，应用级跳转在最左 NavRail。
          与分类管理面板共用玻璃材质、圆角与上下留白；右边框画在卡片内缘。 */}
      <If when={fullNav()}>
        <View
          class="shrink-0"
          style={{
            paddingTop: PANEL_METRICS.inset,
            paddingBottom: PANEL_METRICS.inset,
            width: windowSize().width >= FOUR_K_MIN ? 220 : 200,
          }}
        >
          <LiquidGlass
            class="h-full w-full gap-1 px-3 py-5"
            radius={PANEL_METRICS.radius}
            specular={0.2}
            tintAlpha={0.36}
            style={{ borderRightWidth: 1, borderRightColor: token('border') }}
          >
            <Text class="mb-2 px-2 text-sm font-semibold text-foreground">{t('nav.settings')}</Text>
            <Each of={SECTIONS} key={(section) => section.key}>
              {(section) => navRow(section())}
            </Each>
          </LiquidGlass>
        </View>
      </If>

      {/* 内容区：全断点单页滚动；≥1000 时左侧子导航负责锚点跳转。 */}
      <View class="min-w-0 flex-1 min-h-0">
        <Scroll
          ref={(ref) => {
            scrollRef = ref
          }}
          class="flex-1"
          contentClass={
            'w-full mx-auto pb-16 ' +
            (phone() ? 'px-4 pt-4 ' : 'px-6 pt-6 ') +
            (windowSize().width >= FOUR_K_MIN ? 'max-w-[1600px]' : 'max-w-[980px]')
          }
          // 卡片间距与导航/分类面板的玻璃卡片一致，统一取 PANEL_METRICS.inset。
          // 手机窄视口下内容容器自动宽会溢出右缘：宽度显式取窗口宽，
          // 内边距仍由 contentClass 负责。
          contentStyle={{
            gap: PANEL_METRICS.inset,
            ...(phone() ? { width: logicalWidth(windowSize().width) } : {}),
          }}
          onScroll={onScroll}
        >
          {/* 更新：版本信息 + 检查频率 + 手动检查与结果状态。 */}
          <View
            ref={anchorRef('update')}
            onLayout={(e) => onAnchorLayout('update', e)}
            class="gap-4"
          >
            <SettingsCard>
              <CardHeader
                icon="refresh"
                title={t('update.title')}
                hint={t('update.hint')}
                action={
                  <View class="flex-row items-center gap-2">
                    {/* 应用标识 + 版本：无边框无底色，作为卡片头右侧操作区；
                          Badge 紧随 Mend 名称，版本与构建合并成一行。
                          OTA 代码包运行时「外壳」与「代码」是两个版本（标题栏
                          显示的是外壳），分两行如实展示，避免看起来自相矛盾。 */}
                    <View class="flex-row flex-wrap items-center gap-3">
                      <View class="h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary">
                        <Icon name="shield" size={20} color={token('primary-foreground')} />
                      </View>
                      <View class="gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <Text class="text-sm font-semibold text-foreground">
                            {appInfo().name ?? 'Mend'}
                          </Text>
                          <Badge label={t('settings.clientKind')} />
                        </View>
                        <If when={runningPackage()}>
                          {(running) => (
                            <Text class="text-xs text-muted-foreground">
                              {t('update.shellLine', {
                                version: shellInfo().version ?? appInfo().version ?? '',
                                build: shellInfo().build ?? appInfo().build ?? 0,
                              })}
                              {' · '}
                              {t('update.packageLine', {
                                version: running().version,
                                build: running().build,
                              })}
                            </Text>
                          )}
                        </If>
                        <If when={!runningPackage()}>
                          <Text class="text-xs text-muted-foreground">
                            {t('update.shellInfo', {
                              version: appInfo().version ?? '',
                              build: appInfo().build ?? 0,
                            })}
                          </Text>
                        </If>
                        {/* 外壳落后于代码包：OTA 只换了代码，原生层还是旧的。
                              「检查更新」时优先推整包而不是 OTA 包，否则外壳永远追不上，
                              依赖新原生方法的功能（开机自启）会一直不可用。 */}
                        <If
                          when={isShellOutdated(
                            runningPackage()?.build,
                            shellInfo().build ?? appInfo().build,
                          )}
                        >
                          <Text class="text-[11px] text-amber-600 dark:text-amber-400">
                            {t('update.shellOutdated')}
                          </Text>
                        </If>
                      </View>
                    </View>
                  </View>
                }
              />

              {/* 卡片头与频率控制区之间的浅灰分割线。 */}
              <View class="h-px w-full bg-border" />

              {/* 频率选择居左；窄屏按钮排在下方，桌面按钮放右侧并与选择框垂直居中。 */}
              <View class={phone() ? 'gap-2' : 'flex-row items-start gap-4'}>
                <View class="min-w-0 flex-1 gap-1">
                  <Field label={t('update.checkInterval')} class={controlClass()}>
                    <SelectField
                      items={UPDATE_INTERVAL_OPTIONS.map((days) => ({
                        value: String(days),
                        title:
                          days === 0
                            ? t('update.intervalEveryLaunch')
                            : days === 7
                              ? t('update.intervalWeek')
                              : days === 30
                                ? t('update.intervalMonth')
                                : t('update.intervalYear'),
                      }))}
                      value={String(preferences().updateCheckIntervalDays)}
                      onChange={(value) => {
                        if (value !== null) setUpdateCheckIntervalDays(Number(value))
                      }}
                      class="w-full"
                    />
                  </Field>
                  {/* 提示文案跟随卡片宽度，不挤在 240px 控件里换行。 */}
                  <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {t('update.checkIntervalHint')}
                  </Text>
                </View>
                <View class={phone() ? '' : 'pt-[20px]'}>
                  <SoftButton
                    label={updateBusy() ? t('common.loading') : t('update.checkNow')}
                    icon="refresh"
                    testID="settings-check-update"
                    disabled={updateBusy()}
                    onPress={() => void checkForUpdates()}
                  />
                </View>
              </View>

              <If when={updateUpToDate() && !updateBusy()}>
                <View class="flex-row items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2.5">
                  <Icon name="check" size={14} color={token('success')} />
                  <Text class="text-xs font-medium text-success">{t('update.upToDate')}</Text>
                </View>
              </If>

              <If when={updatePackage()}>
                <View class="flex-row items-center gap-3 rounded-lg border border-success/30 bg-success/10 p-3">
                  <Icon name="download" size={15} color={token('success')} />
                  <View class="flex-1 gap-0.5">
                    <Text class="text-xs font-medium text-success">{t('update.packageFound')}</Text>
                    <Text class="text-[11px] text-muted-foreground">
                      {t('update.packageVersion', {
                        version: updatePackage()?.version ?? '',
                        build: updatePackage()?.build ?? 0,
                      })}
                    </Text>
                  </View>
                  <SoftButton
                    label={t('update.updateNow')}
                    icon="download"
                    tone="primary"
                    disabled={updateBusy()}
                    onPress={() => openUpdatePrompt('package')}
                  />
                </View>
              </If>

              <If when={!updatePackage() && updateApp()}>
                <View class="flex-row items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
                  <Icon name="download" size={15} color={token('foreground')} />
                  <View class="flex-1 gap-0.5">
                    <Text class="text-xs font-medium text-foreground">
                      {isShellOnlyUpdate(updateApp())
                        ? t('update.promptShellTitle', { version: updateApp()?.version ?? '' })
                        : t('update.appAvailable', { version: updateApp()?.version ?? '' })}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground">{t('update.notesTitle')}</Text>
                  </View>
                  <SoftButton
                    label={t('update.updateNow')}
                    icon="download"
                    tone="primary"
                    disabled={updateBusy() || !updateApp()?.canInstall}
                    onPress={() => openUpdatePrompt('app')}
                  />
                </View>
              </If>

              <If when={updateError()}>
                <Text class="text-xs text-destructive">{updateError()}</Text>
              </If>
            </SettingsCard>
          </View>

          {/* 外观与行为：标题进卡片，主题/语言纵向排列。 */}
          <View
            ref={anchorRef('appearance')}
            onLayout={(e) => onAnchorLayout('appearance', e)}
            class="gap-4"
          >
            <SettingsCard class="relative overflow-hidden">
              {/* 装饰画绝对定位作卡片背景，不参与布局，避免撑大标题与字段间距。 */}
              <If when={showArt()}>
                <View class="pointer-events-none absolute right-5 top-5">
                  <HeroArt />
                </View>
              </If>
              <CardHeader
                icon="palette"
                title={t('settings.appearance')}
                hint={t('settings.pageHint')}
              />
              <View class="gap-4">
                <Field
                  label={t('settings.theme')}
                  hint={t('settings.themeHint')}
                  icon="sun"
                  class="w-full"
                >
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={THEME_CHOICES} key={(choice) => choice.value}>
                      {(choice) => {
                        const selected = () => preferences().theme === choice().value
                        return (
                          <View
                            role="button"
                            testID={`settings-theme-${choice().value}`}
                            accessibilityLabel={t(choice().titleKey)}
                            class={
                              'min-w-[92px] max-w-[160px] flex-1 cursor-pointer gap-1.5 rounded-lg border p-1.5 transition ' +
                              (selected()
                                ? 'border-primary ring-1 ring-primary '
                                : 'border-border hover:bg-accent ')
                            }
                            onPress={() => setTheme(choice().value)}
                          >
                            <ThemePreview kind={choice().preview} />
                            <Text
                              class={
                                'text-center text-[11px] ' +
                                (selected() ? 'font-medium text-primary' : 'text-muted-foreground')
                              }
                            >
                              {t(choice().titleKey)}
                            </Text>
                          </View>
                        )
                      }}
                    </Each>
                  </View>
                </Field>
                <Field
                  label={t('settings.layoutScale')}
                  hint={t('settings.layoutScaleHint')}
                  icon="grid"
                  class="w-full"
                >
                  <View class="w-full max-w-[420px] gap-1">
                    <Slider
                      testID="settings-layout-scale"
                      accessibilityLabel={t('settings.layoutScale')}
                      value={preferences().layoutScale}
                      min={LAYOUT_SCALE_MIN}
                      max={LAYOUT_SCALE_MAX}
                      step={LAYOUT_SCALE_STEP}
                      onChange={(event) => {
                        const value = event.value
                        if (typeof value === 'number') setLayoutScale(value)
                      }}
                      trackClass="h-6 justify-center"
                      indicatorClass="h-1 rounded-full bg-border"
                      rangeClass="rounded-full bg-primary"
                      thumbClass="size-3.5 rounded-full border-2 border-primary bg-card shadow-sm"
                    />
                    <View class="flex-row justify-between px-0.5">
                      <Text class="text-[11px] text-muted-foreground">
                        {t('settings.layoutScaleSmall')}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground">
                        {t('settings.layoutScaleDefault')}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground">
                        {t('settings.layoutScaleLarge')}
                      </Text>
                    </View>
                  </View>
                </Field>
                <SwitchField
                  checked={preferences().gradientBackground}
                  onChange={(checked) => setGradientBackground(checked)}
                  label={t('settings.gradientBackground')}
                  hint={t('settings.gradientBackgroundHint')}
                  testID="settings-particle-background"
                  leading
                />
                <Field
                  label={t('settings.language')}
                  hint={t('settings.languageHint')}
                  icon="globe"
                  class={controlClass()}
                >
                  <SelectField
                    items={[
                      { value: '', title: t('settings.languageSystem') },
                      ...LANGUAGES.map((language) => ({
                        value: language.value,
                        title: language.label,
                      })),
                    ]}
                    value={preferences().language ?? ''}
                    onChange={(value) => setLanguage(value ? value : null)}
                    class="w-full"
                  />
                </Field>
                <SwitchField
                  checked={preferences().closeMinimizeToTray}
                  onChange={(checked) => setCloseMinimizeToTray(checked)}
                  label={t('settings.closeMinimizeToTray')}
                  hint={t('settings.closeMinimizeToTrayHint')}
                  testID="settings-close-minimize-to-tray"
                  leading
                />
                <If when={platform.desktop}>
                  <SwitchField
                    checked={preferences().autoStart}
                    onChange={(checked) => toggleAutoStart(checked)}
                    label={t('settings.autoStart')}
                    hint={
                      autoStartReady
                        ? t('settings.autoStartHint')
                        : t('settings.autoStartNeedsUpdate')
                    }
                    disabled={!autoStartReady}
                    testID="settings-auto-start"
                    leading
                  />
                </If>
              </View>
            </SettingsCard>
          </View>

          {/* 安全：自动锁定 → 免主密码解锁（完整风险提示）→ 修改主密码。 */}
          <View
            ref={anchorRef('security')}
            onLayout={(e) => onAnchorLayout('security', e)}
            class="gap-4"
          >
            <SettingsCard>
              <CardHeader
                icon="shield"
                title={t('settings.security')}
                hint={t('settings.autoLockHint')}
              />
              <Field label={t('settings.autoLock')} class={controlClass()}>
                <SelectField
                  items={AUTO_LOCK_OPTIONS.map((minutes) => ({
                    value: String(minutes),
                    title:
                      minutes === 0 ? t('settings.off') : t('settings.minutes', { n: minutes }),
                  }))}
                  value={String(preferences().autoLockMinutes)}
                  onChange={(value) => {
                    if (value !== null) setAutoLockMinutes(Number(value))
                  }}
                  class="w-full"
                />
              </Field>
              <SwitchField
                checked={deviceUnlockOn()}
                onChange={toggleDeviceUnlock}
                label={t('settings.deviceUnlock')}
                hint={t('settings.deviceUnlockHint')}
                leading
              />
              <WarningBanner text={t('settings.deviceUnlockWarning')} />
              <SwitchField
                checked={preferences().offline}
                onChange={(checked) => toggleOfflineMode(checked)}
                label={t('settings.offline')}
                hint={t('settings.offlineHint')}
                leading
              />
            </SettingsCard>

            <SettingsCard>
              <CardHeader
                icon="lock"
                title={t('settings.changePassword')}
                hint={t('settings.changePasswordHint')}
              />
              <View class="gap-3">
                <Field label={t('settings.oldPassword')} class={controlClass()}>
                  <PasswordField
                    value={oldPassword()}
                    onChange={oldPassword.set}
                    placeholder={t('settings.oldPassword')}
                    reveal={false}
                    autoComplete="current-password"
                    accessibilityLabel={t('settings.oldPassword')}
                  />
                </Field>
                <Field label={t('settings.newPassword')} class={controlClass()}>
                  <PasswordField
                    value={newPassword()}
                    onChange={newPassword.set}
                    placeholder={t('settings.newPassword')}
                    reveal={false}
                    autoComplete="new-password"
                    accessibilityLabel={t('settings.newPassword')}
                  />
                </Field>
                <Field label={t('settings.confirmPassword')} class={controlClass()}>
                  <PasswordField
                    value={confirmPassword()}
                    onChange={confirmPassword.set}
                    placeholder={t('settings.confirmPassword')}
                    reveal={false}
                    autoComplete="new-password"
                    accessibilityLabel={t('settings.confirmPassword')}
                  />
                </Field>
                <SoftButton
                  label={passwordBusy() ? t('common.loading') : t('common.save')}
                  icon="check"
                  tone="primary"
                  disabled={passwordBusy()}
                  class={controlClass()}
                  testID="settings-save-password"
                  onPress={() => void changePassword()}
                />
              </View>
              <If when={passwordError()}>
                <Text class="text-xs text-destructive">{passwordError()}</Text>
              </If>
            </SettingsCard>
          </View>

          {/* 库文件自选：文件本身就是完整的保险库，切换后应用重新走启动流程。 */}
          <View ref={anchorRef('vault')} onLayout={(e) => onAnchorLayout('vault', e)} class="gap-4">
            <SettingsCard>
              <CardHeader icon="database" title={t('vault.sectionTitle')} hint={t('vault.hint')} />
              <View class="flex-row items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <View class="h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <Icon name="database" size={15} color={token('primary')} />
                </View>
                <View class="flex-1 gap-0.5">
                  <Text class="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {t('vault.current')}
                  </Text>
                  <Text class="text-xs text-foreground" style={{ numberOfLines: 2 }}>
                    {status().dbPath || '…'}
                  </Text>
                </View>
                <SoftButton
                  icon="copy"
                  accessibilityLabel={t('vault.copyPath')}
                  tooltip={t('vault.copyPath')}
                  testID="settings-copy-path"
                  disabled={!status().dbPath}
                  onPress={() => void copyText(status().dbPath)}
                />
              </View>
              {/* 最近使用：最多露出 3 行，超出滚动；点选切换、右侧只删引用。 */}
              <View class="gap-1.5">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {t('vault.recentTitle')}
                </Text>
                <If when={preferences().recentVaults.length > 0}>
                  <Scroll class="max-h-[140px]" contentClass="gap-1">
                    {preferences().recentVaults.map((path, index) => {
                      const isCurrent = path === status().dbPath
                      return (
                        <View
                          testID={`settings-recent-vault-${index}`}
                          class="flex-row items-center gap-2 rounded-lg border border-border bg-muted/30 px-2.5 py-1.5"
                        >
                          <View class="w-3.5 shrink-0 items-center">
                            {isCurrent ? (
                              <Icon name="check" size={12} color={token('primary')} />
                            ) : null}
                          </View>
                          {isCurrent ? (
                            <Text class="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              {t('vault.currentBadge')}
                            </Text>
                          ) : null}
                          <View
                            role="button"
                            testID={`settings-recent-switch-${index}`}
                            accessibilityLabel={path}
                            class="min-w-0 flex-1 cursor-pointer"
                            onPress={() => {
                              if (!isCurrent && !authBusy()) void switchToVaultFile(path)
                            }}
                          >
                            <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                              {baseName(path)}
                            </Text>
                            <Text
                              class="text-[10px] text-muted-foreground"
                              style={{ numberOfLines: 1 }}
                            >
                              {path}
                            </Text>
                          </View>
                          <SoftButton
                            icon="trash"
                            tone="danger"
                            iconSize={14}
                            accessibilityLabel={t('vault.removeRecent')}
                            tooltip={t('vault.removeRecent')}
                            testID={`settings-recent-remove-${index}`}
                            class="shrink-0"
                            onPress={() => removeRecent(path)}
                          />
                        </View>
                      )
                    })}
                  </Scroll>
                </If>
                <If when={preferences().recentVaults.length === 0}>
                  <Text class="text-xs text-muted-foreground">{t('vault.noRecent')}</Text>
                </If>
                <Text class="text-[10px] text-muted-foreground">{t('vault.removeRecentHint')}</Text>
              </View>
              <View class={phone() ? 'gap-2' : 'flex-row flex-wrap gap-2'}>
                <SoftButton
                  label={t('vault.reveal')}
                  icon="eye"
                  class={phone() ? 'w-full' : ''}
                  onPress={() => void reveal()}
                />
                <SoftButton
                  label={t('vault.switch')}
                  icon="folder"
                  class={phone() ? 'w-full' : ''}
                  disabled={authBusy()}
                  onPress={() => void pickExistingVaultFile()}
                />
                <SoftButton
                  label={t('vault.create')}
                  icon="plus"
                  class={phone() ? 'w-full' : ''}
                  disabled={authBusy()}
                  onPress={() => void pickNewVaultFile()}
                />
                <SoftButton
                  label={t('vault.useDefault')}
                  icon="restore"
                  class={phone() ? 'w-full' : ''}
                  disabled={authBusy()}
                  onPress={() => void useDefaultVaultFile()}
                />
              </View>
            </SettingsCard>
          </View>

          {/* 数据备份：整库快照 + 配置打成加密压缩包，位置由用户自己选。 */}
          <View
            ref={anchorRef('backup')}
            onLayout={(e) => onAnchorLayout('backup', e)}
            class="gap-4"
          >
            <SettingsCard>
              <CardHeader icon="archive" title={t('backup.sectionTitle')} hint={t('backup.hint')} />
              <Field
                label={t('backup.passwordLabel')}
                hint={t('backup.passwordHint')}
                class={controlClass()}
              >
                <PasswordField
                  value={backupPassword()}
                  onChange={backupPassword.set}
                  placeholder={t('backup.passwordLabel')}
                  reveal={false}
                  autoComplete="current-password"
                  accessibilityLabel={t('backup.passwordLabel')}
                />
              </Field>
              <View class="gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                <Text class="text-[10px] uppercase tracking-wide text-muted-foreground">
                  {t('backup.lastTitle')}
                </Text>
                <Text class="text-xs text-foreground" style={{ numberOfLines: 2 }}>
                  {backupPath() || t('backup.never')}
                </Text>
                <Text class="text-[10px] text-muted-foreground">{t('backup.storageHint')}</Text>
              </View>
              <View class={phone() ? 'gap-2' : 'flex-row flex-wrap gap-2'}>
                <SoftButton
                  label={backupBusy() ? t('common.loading') : t('backup.create')}
                  icon="download"
                  tone="primary"
                  class={phone() ? 'w-full' : ''}
                  testID="settings-backup-create"
                  disabled={backupBusy()}
                  onPress={() => void backupNow()}
                />
                <SoftButton
                  label={t('backup.open')}
                  icon="folder"
                  class={phone() ? 'w-full' : ''}
                  testID="settings-backup-open"
                  disabled={!backupPath() || backupBusy()}
                  onPress={() => void openBackup()}
                />
                <SoftButton
                  label={t('backup.restore')}
                  icon="upload"
                  class={phone() ? 'w-full' : ''}
                  testID="settings-backup-restore"
                  disabled={backupBusy()}
                  onPress={requestRestore}
                />
              </View>
              <If when={backupError()}>
                <Text class="text-xs text-destructive">{backupError()}</Text>
              </If>
              <WarningBanner text={t('backup.restoreWarning')} />
            </SettingsCard>
          </View>

          {/* 图标：内置 30 枚常用图标，完整包由用户按源下载到数据目录。 */}
          <View ref={anchorRef('icons')} onLayout={(e) => onAnchorLayout('icons', e)} class="gap-4">
            <SettingsCard>
              <CardHeader icon="grid" title={t('iconPack.title')} hint={t('iconPack.hint')} />

              {/* 网站图标总开关：控制是否联网取真实 favicon，归入图标块。 */}
              <SwitchField
                checked={preferences().siteIcons}
                onChange={(checked) => {
                  setSiteIcons(checked)
                  if (checked) startSiteIconFetch()
                  else stopSiteIconFetch()
                }}
                label={t('settings.siteIcons')}
                hint={t('settings.siteIconsHint')}
                leading
              />

              {/* 图标缓存：跟图标资源放在一起，提示文案走卡片全宽不换行。 */}
              <View class="gap-1">
                <Field label={t('settings.iconsCache')} icon="database" class={controlClass()}>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <SoftButton
                      label={t('settings.clearIcons')}
                      icon="trash"
                      onPress={async () => {
                        try {
                          const removed = await clearSiteIcons()
                          toast(t('settings.iconsCleared', { n: removed }))
                        } catch (error) {
                          showError(error)
                        }
                      }}
                    />
                    <SoftButton
                      label={t('iconPack.openFolder')}
                      icon="folder"
                      testID="settings-icon-pack-open-folder"
                      onPress={() => void revealIconPacks()}
                    />
                  </View>
                </Field>
                <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {t('settings.clearIconsHint')}
                </Text>
              </View>

              <View class={phone() ? 'gap-2' : 'flex-row flex-wrap gap-2'}>
                {ICON_PACKS.map((pack) => {
                  const state = iconPackStatus(pack.id)
                  return (
                    <View
                      class={
                        'gap-2 rounded-lg border border-border bg-muted/40 p-3 ' +
                        (phone() ? '' : 'min-w-[320px] flex-1')
                      }
                    >
                      <View class="flex-row flex-wrap items-center justify-between gap-2">
                        <Text class="text-xs font-medium text-foreground">{t(pack.labelKey)}</Text>
                        <Text class="text-[11px] text-muted-foreground">
                          {state.installed
                            ? t('iconPack.installed', {
                                n: state.count,
                                size: (state.size / 1048576).toFixed(1),
                              })
                            : t('iconPack.notInstalled')}
                        </Text>
                      </View>
                      <View class={phone() ? 'gap-2' : 'flex-row gap-2'}>
                        {ICON_PACK_SOURCES.map((source) => (
                          <SoftButton
                            label={
                              state.busy ? t('iconPack.downloading') : t(pack.downloadKeys[source])
                            }
                            icon="download"
                            class={phone() ? 'w-full' : 'flex-1'}
                            testID={`settings-icon-pack-${pack.id}-${source}`}
                            disabled={state.busy}
                            onPress={() => void downloadIconPack(pack.id, source)}
                          />
                        ))}
                      </View>
                      {/* 下载进度改由窗口顶部悬浮条统一显示（IconPackProgressHost）。 */}
                      <If when={state.error}>
                        <Text class="text-xs text-destructive">{state.error}</Text>
                      </If>
                    </View>
                  )
                })}
              </View>
            </SettingsCard>
          </View>

          {/* 关于：源码与镜像入口，整张卡都是跳转区（用户主动打开浏览器，不受离线模式拦截）。
              免责声明与 README / LICENSE 同源，走 i18n 文案，不放硬编码中英文。 */}
          <View ref={anchorRef('about')} onLayout={(e) => onAnchorLayout('about', e)} class="gap-4">
            <SettingsCard>
              <CardHeader icon="info" title={t('about.title')} hint={t('about.hint')} />
              <View class="gap-2.5">
                <Each of={ABOUT_LINKS} key={(link) => link.key}>
                  {(link) => (
                    <View
                      role="button"
                      testID={`about-link-${link().key}`}
                      accessibilityLabel={`${t('about.open')} ${link().url}`}
                      class="flex-row items-center gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5 cursor-pointer transition hover:bg-accent active:opacity-70"
                      onPress={() => void openExternal(link().url)}
                    >
                      <View class="h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                        <Icon name={link().icon} size={17} color={token('primary')} />
                      </View>
                      <View class="min-w-0 flex-1 gap-0.5">
                        <Text class="text-xs font-medium text-foreground">{t('about.open')}</Text>
                        <Text
                          class="text-[11px] text-muted-foreground"
                          style={{ numberOfLines: 1 }}
                        >
                          {link().url}
                        </Text>
                      </View>
                    </View>
                  )}
                </Each>
                <SoftButton
                  label={t('about.openLog')}
                  icon="folder"
                  class="self-start"
                  testID="about-open-log"
                  onPress={() => void openLog()}
                />
                <Text class="text-[11px] text-muted-foreground">{t('about.logHint')}</Text>
              </View>
              <View class="gap-1.5 border-t border-border pt-3">
                <Text class="text-xs font-semibold text-foreground">
                  {t('about.disclaimerTitle')}
                </Text>
                <Text class="text-[11px] text-muted-foreground">{t('about.disclaimer1')}</Text>
                <Text class="text-[11px] text-muted-foreground">{t('about.disclaimer2')}</Text>
                <Text class="text-[11px] text-muted-foreground">{t('about.disclaimer3')}</Text>
              </View>
            </SettingsCard>
          </View>
        </Scroll>
      </View>
    </View>
  )
}

/** 主题卡缩略图：用固定色画一个「窗口」，跟随系统则左右各画一半浅/深。
 *  这里故意不用主题 token —— 缩略图要忠实呈现该主题本身，而不是当前主题。 */
function ThemePreview(props: { kind: 'light' | 'dark' | 'system' }) {
  const light = (
    <View class="h-full flex-1 gap-1 p-1.5" style={{ backgroundColor: '#f4f6ff' }}>
      <View class="flex-row gap-0.5">
        <View class="h-1 w-1 rounded-full" style={{ backgroundColor: '#c9d2e8' }} />
        <View class="h-1 w-1 rounded-full" style={{ backgroundColor: '#c9d2e8' }} />
      </View>
      <View class="h-1 w-9 rounded-full" style={{ backgroundColor: '#cfd8ec' }} />
      <View class="h-1 w-6 rounded-full" style={{ backgroundColor: '#dfe5f2' }} />
      <View class="h-1 w-8 rounded-full" style={{ backgroundColor: '#dfe5f2' }} />
    </View>
  )
  const dark = (
    <View class="h-full flex-1 gap-1 p-1.5" style={{ backgroundColor: '#1b1f3a' }}>
      <View class="flex-row gap-0.5">
        <View class="h-1 w-1 rounded-full" style={{ backgroundColor: '#5b6494' }} />
        <View class="h-1 w-1 rounded-full" style={{ backgroundColor: '#5b6494' }} />
      </View>
      <View class="h-1 w-9 rounded-full" style={{ backgroundColor: '#4a5488' }} />
      <View class="h-1 w-6 rounded-full" style={{ backgroundColor: '#333c6b' }} />
      <View class="h-1 w-8 rounded-full" style={{ backgroundColor: '#333c6b' }} />
    </View>
  )
  return (
    <View class="h-12 w-full flex-row overflow-hidden rounded-md border border-border">
      {props.kind === 'light' ? (
        light
      ) : props.kind === 'dark' ? (
        dark
      ) : (
        <>
          {light}
          {dark}
        </>
      )}
    </View>
  )
}

/** 页头装饰：两扇叠放的「窗口」+ 调色盘徽章，全部用主题 token 绘制，
 *  浅/深色自动适配，不引入位图资源。 */
function HeroArt() {
  return (
    <View class="pointer-events-none relative h-[84px] w-[210px] shrink-0">
      <View class="absolute left-0 top-4 h-[62px] w-[150px] gap-1.5 rounded-lg border border-border bg-card p-2.5 shadow-sm">
        <View class="flex-row gap-1">
          <View class="h-1.5 w-1.5 rounded-full bg-border" />
          <View class="h-1.5 w-1.5 rounded-full bg-border" />
          <View class="h-1.5 w-1.5 rounded-full bg-border" />
        </View>
        <View class="h-1.5 w-24 rounded-full bg-muted" />
        <View class="h-1.5 w-16 rounded-full bg-muted" />
        <View class="h-1.5 w-20 rounded-full bg-muted" />
      </View>
      <View class="absolute left-[52px] top-0 h-[62px] w-[150px] gap-1.5 rounded-lg border border-primary/25 bg-secondary p-2.5 shadow-md">
        <View class="flex-row gap-1">
          <View class="h-1.5 w-1.5 rounded-full bg-primary/40" />
          <View class="h-1.5 w-1.5 rounded-full bg-primary/40" />
          <View class="h-1.5 w-1.5 rounded-full bg-primary/40" />
        </View>
        <View class="h-1.5 w-24 rounded-full bg-primary/20" />
        <View class="h-1.5 w-16 rounded-full bg-primary/20" />
        <View class="h-1.5 w-20 rounded-full bg-primary/20" />
      </View>
      <View class="absolute bottom-0 right-0 h-10 w-10 items-center justify-center rounded-full bg-primary shadow-md">
        <Icon name="palette" size={18} color={token('primary-foreground')} />
      </View>
    </View>
  )
}
