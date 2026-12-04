import { expect, test } from 'nsh/test'

import {
  isPackageSkipTooLarge,
  isShellOnlyUpdate,
  isShellOutdated,
  shouldWaitForIdle,
  STARTUP_IDLE_DELAY_MS,
} from './lib/update'

// OTA 只换代码包不换外壳。代码包 build 高于外壳 build 时必须判为「外壳落后」，
// 让检查更新改推整包——否则依赖新原生层的能力（开机自启）会一直不可用。
test('shell is outdated only when a running package is newer than the shell', () => {
  // 真实场景：0.6.2 外壳（构建 31）+ 0.6.3 代码包（构建 32）。
  expect(isShellOutdated(32, 31)).toBe(true)

  // 外壳与代码包构建一致 / 外壳更新：都不算落后。
  expect(isShellOutdated(32, 32)).toBe(false)
  expect(isShellOutdated(32, 33)).toBe(false)

  // 没有 OTA 代码包（原生安装的应用）：无从比较，不判落后。
  expect(isShellOutdated(null, 31)).toBe(false)
  expect(isShellOutdated(undefined, 31)).toBe(false)
})

// 跳版保护：用户跳过中间的整包升级时，宿主能力可能落后于新代码所需的
// 授权（0.6.17 事故），这类 OTA 必须改走整包。相邻版本（差 1）才放行。
test('OTA package is rejected when it skips builds beyond the running code', () => {
  // 相邻版本：允许 OTA（0.6.16 宿主 50 → 0.6.17 代码包 51）。
  expect(isPackageSkipTooLarge(51, 50)).toBe(false)
  expect(isPackageSkipTooLarge(52, 51)).toBe(false)

  // 跳版：停在 50 的整包用户收到 53 的代码包，中间隔了 51/52 的整包升级。
  expect(isPackageSkipTooLarge(53, 50)).toBe(true)
  expect(isPackageSkipTooLarge(52, 50)).toBe(true)

  // 缺 build 信息（开发/测试环境）：不拦，交给 nsh 自身校验。
  expect(isPackageSkipTooLarge(null, 50)).toBe(false)
  expect(isPackageSkipTooLarge(53, null)).toBe(false)
})

// OTA 到位后 checkForUpdate 仍会返回一条 shell=true 的「更新」——代码已最新，
// 只有外壳旧。不能当成「发现新版本」弹窗，也不能让 pending 标记残留导致
// 「上次的更新没有完成」误报（0.6.19 实际遇到的问题）。
test('shell-only update is distinguished from a real app update', () => {
  const base = {
    version: '0.6.19',
    url: 'https://example.com/x.zip',
    canInstall: true,
    notes: null,
  }
  expect(isShellOnlyUpdate({ ...base, shell: true })).toBe(true)
  expect(isShellOnlyUpdate({ ...base, shell: false })).toBe(false)
  expect(isShellOnlyUpdate(null)).toBe(false)
})

// 启动不立即查更新：必须连续空闲 3 分钟；只有续接上次未完成的安装才免等。
test('startup update check waits for a three-minute idle window', () => {
  expect(STARTUP_IDLE_DELAY_MS).toBe(180_000)
  expect(shouldWaitForIdle(0, false)).toBe(true)
  expect(shouldWaitForIdle(179_999, false)).toBe(true)
  expect(shouldWaitForIdle(180_000, false)).toBe(false)
  expect(shouldWaitForIdle(0, true)).toBe(false)
})
