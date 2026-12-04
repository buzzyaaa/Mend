import { colorScheme, signal, Text, token, View } from 'nsh'
import { Menu, MenuItem, MenuSeparator } from 'nsh/base'
import { t } from 'nsh/i18n'

import { NAV_RAIL_WIDTH, PANEL_METRICS } from '../lib/panel-metrics'
import { preferences, toggleTheme } from '../lib/preferences'
import {
  activePage,
  lockVault,
  pickExistingVaultFile,
  pickNewVaultFile,
  status,
  switchToVaultFile,
  toggleOfflineMode,
  useDefaultVaultFile,
} from '../lib/state'
import { Icon } from './Icon'
import { LiquidGlass } from './LiquidGlass'
import { IconButton } from './ui'

/** 解锁后的功能导航栏：顶部依次是「密码列表 → 预设值」，底部一组依次是
 *  锁定 → 日/夜主题 → 离线模式 → 切换数据库 → 设置（紧凑布局横向同序）。
 *  主题按钮只做即时切换，不显示选中态；「跟随系统」请到设置页选。
 *  选中项用品牌色底 + 品牌色图标，与设置子导航的选中态一致。 */
export function NavRail(props: { compact?: boolean }) {
  const currentPath = () => status().dbPath
  const recent = () => preferences().recentVaults
  const switchOpen = signal(false)

  /** 路径只显示文件名，完整路径在 tooltip（accessibilityLabel）里可读。 */
  const baseName = (path: string) => {
    const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    return cut >= 0 ? path.slice(cut + 1) : path
  }

  const recentItems = () =>
    recent().map((path, index) => {
      const isCurrent = path === currentPath()
      return (
        <MenuItem
          class="h-8 flex-row items-center gap-2 rounded px-2 hover:bg-accent"
          accessibilityLabel={path}
          testID={`nav-switch-recent-${index}`}
          onSelect={() => {
            if (!isCurrent) void switchToVaultFile(path)
          }}
        >
          <View class="w-4 items-center justify-center">
            {isCurrent ? <Icon name="check" size={13} color={token('primary')} /> : null}
          </View>
          <Text class="max-w-[220px] text-xs text-popover-foreground" style={{ numberOfLines: 1 }}>
            {baseName(path)}
          </Text>
        </MenuItem>
      )
    })

  const switcher = (
    <Menu
      open={switchOpen()}
      onOpenChange={(event) => switchOpen.set(event.open)}
      placement="top"
      align="end"
      offset={6}
      margin={8}
      popupClass="max-h-[360px] min-w-[240px] rounded-lg border border-border bg-popover p-1.5 shadow-lg"
      trigger={
        <IconButton
          icon="database"
          label={t('nav.switchVault')}
          testID="nav-switch"
          size={22}
          style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
          class="rounded-full"
          // 自定义组件作 trigger 时 Menu 不会自动接管点击，显式开菜单。
          onPress={() => switchOpen.set(true)}
        />
      }
    >
      <Text class="px-2 py-1 text-[11px] text-muted-foreground">{t('vault.recentTitle')}</Text>
      {recent().length > 0 ? (
        recentItems()
      ) : (
        <Text class="px-2 py-1.5 text-xs text-muted-foreground">{t('vault.noRecent')}</Text>
      )}
      <MenuSeparator class="my-1 h-px bg-border" />
      <MenuItem
        class="h-8 flex-row items-center gap-2 rounded px-2 hover:bg-accent"
        accessibilityLabel={t('vault.switch')}
        testID="nav-switch-other"
        onSelect={() => void pickExistingVaultFile()}
      >
        <View class="w-4 items-center justify-center">
          <Icon name="folder" size={13} color={token('muted-foreground')} />
        </View>
        <Text class="text-xs text-popover-foreground">{t('vault.switch')}</Text>
      </MenuItem>
      <MenuItem
        class="h-8 flex-row items-center gap-2 rounded px-2 hover:bg-accent"
        accessibilityLabel={t('vault.create')}
        testID="nav-switch-new"
        onSelect={() => void pickNewVaultFile()}
      >
        <View class="w-4 items-center justify-center">
          <Icon name="plus" size={13} color={token('muted-foreground')} />
        </View>
        <Text class="text-xs text-popover-foreground">{t('vault.create')}</Text>
      </MenuItem>
      <MenuItem
        class="h-8 flex-row items-center gap-2 rounded px-2 hover:bg-accent"
        accessibilityLabel={t('vault.useDefault')}
        testID="nav-switch-default"
        onSelect={() => void useDefaultVaultFile()}
      >
        <View class="w-4 items-center justify-center">
          <Icon name="restore" size={13} color={token('muted-foreground')} />
        </View>
        <Text class="text-xs text-popover-foreground">{t('vault.useDefault')}</Text>
      </MenuItem>
    </Menu>
  )

  const entriesButton = (
    <IconButton
      icon="list"
      label={t('entry.listTitle')}
      testID="nav-entries"
      active={activePage() === 'entries'}
      iconColor={activePage() === 'entries' ? token('primary') : undefined}
      size={22}
      style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
      class={'rounded-full ' + (activePage() === 'entries' ? 'bg-primary/10' : '')}
      onPress={() => activePage.set('entries')}
    />
  )

  const presetsButton = (
    <IconButton
      icon="clipboard-list"
      label={t('nav.presets')}
      testID="nav-presets"
      active={activePage() === 'presets'}
      iconColor={activePage() === 'presets' ? token('primary') : undefined}
      size={22}
      style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
      class={'rounded-full ' + (activePage() === 'presets' ? 'bg-primary/10' : '')}
      onPress={() => activePage.set('presets')}
    />
  )

  /** 底部一组：锁定 → 日/夜主题 → 离线 → 切换数据库 → 设置。 */
  const dark = () => colorScheme() === 'dark'
  const bottomActions = (
    <>
      <IconButton
        icon="lock"
        label={t('header.lock')}
        testID="nav-lock"
        size={22}
        style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
        class="rounded-full"
        onPress={() => void lockVault()}
      />
      <IconButton
        icon={dark() ? 'sun' : 'moon'}
        label={t(dark() ? 'nav.themeToLight' : 'nav.themeToDark')}
        testID="nav-theme"
        size={22}
        style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
        class="rounded-full"
        onPress={() => toggleTheme()}
      />
      <IconButton
        icon="wifi-off"
        label={t('settings.offline')}
        testID="nav-offline"
        active={preferences().offline}
        iconColor={preferences().offline ? token('primary') : undefined}
        size={22}
        style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
        class={'rounded-full ' + (preferences().offline ? 'bg-primary/10' : '')}
        onPress={() => toggleOfflineMode(!preferences().offline)}
      />
      {switcher}
      <IconButton
        icon="settings"
        label={t('nav.settings')}
        testID="nav-settings"
        active={activePage() === 'settings'}
        iconColor={activePage() === 'settings' ? token('primary') : undefined}
        size={22}
        style={{ width: PANEL_METRICS.buttonSize, height: PANEL_METRICS.buttonSize }}
        class={'rounded-full ' + (activePage() === 'settings' ? 'bg-primary/10' : '')}
        onPress={() => activePage.set('settings')}
      />
    </>
  )

  if (props.compact) {
    return (
      <View class="flex-row items-center justify-around border-t border-border bg-card px-2 py-1">
        {entriesButton}
        {presetsButton}
        {bottomActions}
      </View>
    )
  }

  // 桌面竖栏：四边留白 / 胶囊内按钮到圆角边缘的间距统一取 PANEL_METRICS，
  // 与分类管理面板同步。内层做成上下半圆的胶囊，玻璃材质由 LiquidGlass 提供。
  // 外层只负责占位与留白，不画背景/边框，玻璃层的采样才能看到下面的极光背景。
  return (
    <View class="h-full shrink-0" style={{ width: NAV_RAIL_WIDTH, padding: PANEL_METRICS.inset }}>
      <LiquidGlass
        capsule
        class="h-full w-full items-center gap-2"
        style={{ paddingTop: PANEL_METRICS.buttonGap, paddingBottom: PANEL_METRICS.buttonGap }}
        specular={0.34}
        tintAlpha={0.16}
      >
        {entriesButton}
        {presetsButton}
        <View class="flex-1" />
        {bottomActions}
      </LiquidGlass>
    </View>
  )
}
