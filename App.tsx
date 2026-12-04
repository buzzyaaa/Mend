import { appInfo, effect, mount, Text, token, View, windowSize } from 'nsh'
import { Scrollbar } from 'nsh/base'
import { currentWindow, isAvailable } from 'nsh/desktop'
import { t } from 'nsh/i18n'
import { runningPackage } from 'nsh/updater'

import { ConfirmDialog } from './components/ConfirmDialog'
import { Icon } from './components/Icon'
import { GradientBackground } from './components/GradientBackground'
import { ToastHost } from './components/ToastHost'
import { ActionButton, FadeIn, Spinner } from './components/ui'
import { MainScreen } from './screens/MainScreen'
import { UnlockScreen } from './screens/UnlockScreen'
import { installReopenHandler, installTrayEffect, installTrayHandlers } from './lib/tray'
import { preferences } from './lib/preferences'
import {
  boot,
  bootReady,
  bootRetrying,
  fatalDetail,
  fatalError,
  modalOpen,
  retryBoot,
  status,
} from './lib/state'

function Splash() {
  return (
    <View class="flex-1 items-center justify-center gap-3">
      <View class="h-10 w-10 items-center justify-center rounded-xl bg-primary">
        <Icon name="shield" size={20} color={token('primary-foreground')} />
      </View>
      <Text class="text-xs text-muted-foreground">{t('common.loading')}</Text>
      <Spinner />
    </View>
  )
}

function Fatal() {
  // nsh 组件只运行一次，只有写在 JSX 里的 signal 读取才是绑定：
  // 不能在函数体里 `const retrying = bootRetrying()`（会永远停在挂载时的值），
  // 否则重试中按钮既不禁用也不显示「重试中…」，重试失败后的 detail 也不会刷新。
  return (
    <View class="flex-1 items-center justify-center p-5">
      <View class="w-full max-w-[460px] gap-3 rounded-xl border border-border bg-card p-5 shadow-lg">
        <View class="flex-row items-center gap-2">
          <Icon name="alert-triangle" size={16} color={token('destructive')} />
          <Text class="text-sm font-semibold text-foreground">{t('error.title')}</Text>
        </View>
        <Text class="text-xs text-muted-foreground">{fatalError()}</Text>
        {/* 原始 code|message：一眼区分 locked / db / io / crypto，不参与 i18n 映射 */}
        <If when={fatalDetail()}>
          {(detail) => <Text class="text-[11px] text-muted-foreground">{detail()}</Text>}
        </If>
        <ActionButton
          label={bootRetrying() ? t('common.retrying') : t('common.retry')}
          icon="refresh"
          variant="primary"
          disabled={bootRetrying()}
          onPress={() => void retryBoot()}
        />
      </View>
    </View>
  )
}

/** 全局滚动条外观：DataTable、侧栏、设置页等所有 `scrollbar=true` 的视图共用。
 *  细胶囊默认半透明，鼠标靠近轨道时变宽变深；内容放得下时组件自己隐藏。 */
Scrollbar.setTheme({
  mode: 'hover',
  motion: { idle: 1200, enter: 120, exit: 240 },
  minThumbLength: 44,
  vertical: {
    class: 'absolute inset-y-0 right-0 w-3 items-end p-0.5',
    thumbClass:
      'w-1.5 rounded-full bg-muted-foreground/55 transition-all group-hover:w-2 hover:bg-muted-foreground/90 active:w-2',
  },
  horizontal: {
    class: 'absolute inset-x-0 bottom-0 h-3 items-end p-0.5',
    thumbClass:
      'h-1.5 rounded-full bg-muted-foreground/55 transition-all group-hover:h-2 hover:bg-muted-foreground/90 active:h-2',
  },
})

let bootRequested = false

function App() {
  // nsh 使用系统标题栏，原生层会画出应用图标与默认的系统窗口按钮；
  // 这里只把标题文字从静态 nsh.json 值更新为带实际版本号的「Mend vX.Y.Z」。
  // 版本取「正在运行的代码包」优先：OTA 包升级后 appInfo() 仍是外壳版本，
  // 标题栏会停在旧号让人以为没更新成功；runningPackage() 才是用户真正跑的代码。
  // currentWindow() 必须在渲染期间取得，桌面 API 不可用时保持静态标题。
  // 读取 bootReady() 作为依赖：挂载时设一次，boot 完成后再设一次——
  // 个别环境（旧外壳 + OTA 包）下挂载时的第一次设置会被丢掉，补设兜底。
  const mainWindow = isAvailable ? currentWindow() : null
  effect(() => {
    bootReady()
    mainWindow?.set({
      title: `${appInfo().name ?? 'Mend'} v${
        runningPackage()?.version ?? appInfo().version ?? '0.4.6'
      }`,
    })
  })

  // 关闭按钮交给应用自己处理（首次询问 / 之后按偏好缩托盘或退出），
  // 托盘图标启动即常驻、退出才移除。两者都必须在这里（渲染期）安装。
  // 单实例召回（nsh.json singleInstance）：二次启动不开新窗口，由已有实例
  // 收到 reopen 后把主窗口拉回来，也要在渲染期尽早装上。
  installTrayHandlers(mainWindow)
  installTrayEffect()
  installReopenHandler()

  effect(() => {
    if (bootRequested) return
    bootRequested = true
    void boot()
  })

  // 布局缩放：nsh 的 fontScale() 只读（跟随系统），应用无法设置。这里用「逻辑视口
  // 反向放大 + 整体 scale」实现：外层按物理窗口铺满并裁剪，内层宽度 = 物理 / 缩放，
  // 再整体放大相同倍数，视觉上正好填满窗口，而内部布局按更大的逻辑尺寸排布。
  // transform 会一起缩放命中测试，拖动滑块时设置页自己也在缩放，效果即时可见。
  // 写在 JSX 里（而非函数体）才能让 signal 读取成为绑定，拖动时下一帧就跟上。
  return (
    <View class="flex-1 overflow-hidden bg-background">
      {/* 粒子背景铺满物理窗口、放在缩放容器之外：界面大小滑块不缩放它，
          它也不会参与内部布局；偏好关闭时整层不渲染。
          放在最底层：卡片、侧栏、导航自己带不透明的 bg-card，会盖住粒子，
          粒子只从它们的间隙与页面空白处透出来，不压任何文字。 */}
      <GradientBackground />
      <View
        testID="ui-scale-root"
        style={{
          width: windowSize().width / preferences().layoutScale,
          height: windowSize().height / preferences().layoutScale,
          scale: preferences().layoutScale,
          transformOrigin: 'top left',
        }}
      >
        <If when={!bootReady()}>
          <Splash />
        </If>
        <If when={bootReady() && fatalError()}>
          <Fatal />
        </If>
        <If when={bootReady() && !fatalError()}>
          <View class="flex-1">
            {/* 三个页面各自淡入：解锁 → 主界面不再硬切。 */}
            <If when={!status().initialized}>
              <FadeIn>
                <UnlockScreen mode="setup" />
              </FadeIn>
            </If>
            <If when={status().initialized && !status().unlocked}>
              <FadeIn>
                <UnlockScreen mode="unlock" />
              </FadeIn>
            </If>
            <If when={status().initialized && status().unlocked}>
              <FadeIn>
                <MainScreen />
              </FadeIn>
            </If>
          </View>
        </If>

        {/* 确认框放最外层：首次关闭询问在解锁页也会触发，不能只挂在主界面里。 */}
        <ConfirmDialog />

        {/* 提示条放在最外层（解锁页也能提示）。弹窗打开时改由弹窗内的那份显示：
            nsh 的 Dialog 是独立原生窗口层，这里的 Overlay 盖不住它的遮罩。 */}
        <If when={!modalOpen()}>
          <ToastHost />
        </If>
      </View>
    </View>
  )
}

mount(App)
