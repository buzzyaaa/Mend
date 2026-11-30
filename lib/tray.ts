/** 系统托盘与关闭按钮行为。
 *
 *  nsh 用系统标题栏，关闭按钮默认直接关窗口。这里把主窗口的 `closeOnPress`
 *  关掉，改为应用自己决定：
 *  - 第一次关闭：弹一次询问（确定＝缩到托盘，取消＝退出），并把选择记进偏好；
 *  - 之后关闭：按偏好静默执行，不再询问，只能在设置里手动改。
 *
 *  托盘图标从启动起常驻，只有退出应用才移除。左键点或菜单「打开主面板」
 *  回密码列表页并 show + focus 窗口；右键菜单固定三项。手机端无桌面 API，
 *  全部逻辑自动降级为直接退出。
 */
import { effect } from 'nsh'
import { Application, Tray, Window, isAvailable, type MenuItem, type WindowRef } from 'nsh/desktop'
import { t } from 'nsh/i18n'

import appIcon from '../assets/icon.png'

import { activePage, bootReady, confirm } from './state'
import { preferences, setCloseMinimizeToTray } from './preferences'

let installed = false
let quitting = false

/** 托盘菜单：打开主面板 / 设置 / 退出 Mend。左键点击等同「打开主面板」。 */
function trayMenu(): MenuItem[] {
  return [
    { label: t('tray.open'), onSelect: () => openMainWindow() },
    { label: t('tray.settings'), onSelect: () => openSettings() },
    { type: 'separator' },
    { label: t('tray.quit'), onSelect: () => quitApp() },
  ]
}

/** 打开主面板：回到启动后的首页（密码列表页），显示并聚焦窗口。
 *  锁定时 App 仍显示解锁页，activePage 的变化不影响它；解锁后自然落在密码列表页。 */
export function openMainWindow(): void {
  activePage.set('entries')
  if (!isAvailable) return
  const win = Window.get('main')
  win?.show()
  win?.focus()
}

/** 从托盘进设置页：先切页再显示窗口，避免用户先看到条目页再跳。 */
function openSettings(): void {
  activePage.set('settings')
  if (!isAvailable) return
  const win = Window.get('main')
  win?.show()
  win?.focus()
}

/** 彻底退出：先撤托盘图标，再走应用级退出（Application.quit 不受 closeOnPress 拦截）。
 *  任何一步失败都不能把退出吞掉——旧外壳 + OTA 包下可能没有 Tray API，
 *  `Tray.set(null)` 一抛错，点关闭按钮就会变成毫无反应。 */
export function quitApp(): void {
  if (quitting) return
  quitting = true
  if (isAvailable) {
    try {
      Tray.set(null)
    } catch {
      // 图标清不掉也要继续退出。
    }
  }
  try {
    if (typeof Application.quit === 'function') {
      Application.quit()
      return
    }
  } catch {
    // 落到下面的窗口关闭兜底。
  }
  if (isAvailable) {
    try {
      // closeOnPress 拦不住显式 close()。
      Window.get('main')?.close()
    } catch {
      // 没有可关的窗口时，平台会随最后一个窗口关闭结束进程。
    }
  }
}

/** 缩到托盘：隐藏窗口，托盘图标保持常驻。隐藏失败就按退化处理，绝不让关闭按钮失效。 */
function minimizeToTray(win: WindowRef): void {
  try {
    win.hide()
  } catch {
    quitApp()
  }
}

/** 首次关闭的询问。取消与 Esc 都走 onCancel（=记录「不缩托盘」并退出）。 */
function askCloseOnce(win: WindowRef): void {
  confirm.set({
    title: t('tray.closeTitle'),
    message: t('tray.closeMessage'),
    confirmLabel: t('tray.minimize'),
    cancelLabel: t('tray.quit'),
    destructive: false,
    onConfirm: () => {
      setCloseMinimizeToTray(true)
      minimizeToTray(win)
    },
    onCancel: () => {
      setCloseMinimizeToTray(false)
      quitApp()
    },
  })
}

/** 在 App 渲染期调用一次：拦截主窗口关闭，按偏好决定缩托盘还是退出。
 *  必须在渲染期取得 `currentWindow()`，之后闭包持有这个引用。 */
export function installTrayHandlers(mainWindow: WindowRef | null): void {
  if (!isAvailable || !mainWindow || installed) return
  installed = true

  mainWindow.set({ closeOnPress: false })
  // 关键兜底：渲染期的一次性 set 在「旧外壳 + OTA 包」环境会被丢弃（标题也
  // 踩过同款坑，见 App.tsx），一旦 closeOnPress 退回 true，点关闭按钮会直接
  // 销毁窗口退出，closePress 回调根本没机会执行。boot 完成后再设一次。
  effect(() => {
    bootReady()
    mainWindow.set({ closeOnPress: false })
  })

  mainWindow.on('closePress', () => {
    try {
      const prefs = preferences()
      // 以开关为准：只有「没做过选择且开关没开」才弹首次询问。老偏好文件可能
      // 出现 closeMinimizeToTray=true 但 trayChoiceMade=false，此时不该弹窗打断。
      if (!prefs.trayChoiceMade && !prefs.closeMinimizeToTray) {
        askCloseOnce(mainWindow)
      } else if (prefs.closeMinimizeToTray) {
        minimizeToTray(mainWindow)
      } else {
        quitApp()
      }
    } catch {
      // 偏好读取/托盘逻辑异常时也要关得掉，不能停在"点了没反应"。
      quitApp()
    }
  })
}

/** 在 App 渲染期调用一次：托盘图标常驻，菜单文案跟随语言。 */
export function installTrayEffect(): void {
  if (!isAvailable) return
  effect(() => {
    // 语言偏好：切语言时菜单文案随之刷新。bootReady：挂载时设一次，boot
    // 完成后再设一次——旧外壳/OTA 包或资源未就绪时首次设置可能被丢，补设兜底。
    preferences().language
    bootReady()
    try {
      Tray.set({
        icon: appIcon,
        tooltip: t('app.name'),
        menu: trayMenu(),
        onClick: () => openMainWindow(),
      })
    } catch {
      // 旧外壳可能没有 Tray API，图标不显示但不能让 effect 抛错影响其它逻辑。
    }
  })
}

/** 单实例召回：nsh.json 开了 `singleInstance` 后，Windows/Linux 上再次启动
 *  不开新窗口，而是给已有实例先发 `reopen` 再发 `secondInstance` 后退出。
 *  这里只听 `reopen`（语义已覆盖两种来源：macOS Dock 重开、Windows/Linux
 *  二次启动），把缩在托盘里的主窗口拉回来——用户再点桌面图标就是这个效果。
 *  旧外壳可能没有 Application.on，包一层 try 不能影响启动。 */
export function installReopenHandler(): void {
  if (!isAvailable) return
  try {
    Application.on('reopen', () => openMainWindow())
  } catch {
    // 旧外壳 + OTA 包下没有该 API，双击图标无召回效果但不报错。
  }
}

/** headless / 无桌面环境下（如 nsh test），复位安装标志避免测试间串扰。 */
export function resetTrayForTest(): void {
  installed = false
  quitting = false
  if (isAvailable) Tray.set(null)
}
