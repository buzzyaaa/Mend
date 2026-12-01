#!/usr/bin/env node
/**
 * 干净的开发入口：`npm run dev` → 本脚本。
 *
 * 为什么需要它：`nsh dev .` 会沿用上一次的开发会话（端口记录在
 * %LOCALAPPDATA%\nsh\dev-sessions）并「接管」旧会话。只要上次的宿主进程还活着
 * （或者还开着旧的打包版 Mend.exe），新起的开发窗口就可能仍然显示旧代码，
 * 表现就是「改了没生效，要清缓存才行」。
 *
 * 启动前做三件事（都幂等，可反复执行）：
 *   1. 结束本仓库内的旧进程：target/debug/nsh-app-*-windows-host.exe（旧开发宿主）
 *      以及 .nsh/out/Mend/Mend.exe（旧的打包版窗口，永远是过期构建）；
 *   2. 结束残留的 nsh 开发服务器（开发会话端口 8790-8799）；
 *   3. 清空 %LOCALAPPDATA%\nsh\dev-sessions 里的端口锁与会话记录。
 * 然后前台启动 `nsh dev .`，参数原样透传（例如 `npm run dev -- --release`）。
 *
 * 还有一个更重要的隔离：**开发阶段的一切都不落到正式版的目录里**。
 *
 *   1. 数据目录：宿主的 process.dataDir 与正式包完全相同（%APPDATA%\com.mend.app），
 *      所以这里给 `nsh dev` 注入 MEND_DATA_DIR=<仓库>\.tmp\dev-appdata\com.mend.app，
 *      原生 `init` 会优先采信它（库文件、偏好、device key、更新状态都跟着走）。
 *   2. 宿主自己的状态：窗口大小/位置、nsh Storage（storage.json）、日志、更新包，
 *      都存在宿主的数据目录里，只靠 MEND_DATA_DIR 拦不住。Windows 上把子进程的
 *      APPDATA 指到 <仓库>\.tmp\dev-appdata，于是开发宿主的整棵应用目录变成
 *      .tmp\dev-appdata\com.mend.app，正式目录一个字节都不会被改写。
 *   3. 整机共享的副作用：开机自启的登录项（HKCU Run / LaunchAgents / autostart）
 *      在隔离模式下由原生 `autostart` 直接跳过，不会把正式版的自启换成开发宿主。
 *
 * 用法：
 *   npm run dev              干净启动（隔离目录：.tmp/dev-appdata）
 *   npm run dev:raw          不清理，直接 `nsh dev .`（仍注入隔离）
 *   node scripts/dev.mjs --dry-run   只打印会清理哪些进程/文件
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const raw = args.includes('--raw')
const passthrough = args.filter((arg) => arg !== '--dry-run' && arg !== '--raw')

/** 开发宿主的 APPDATA 重定向目录（Windows 上整棵应用目录都落到这里）。 */
const devAppData = join(root, '.tmp', 'dev-appdata')
/** 正式版的数据目录，仅用来告警：绝不能让开发库指到它。 */
const prodDataDir = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'com.mend.app',
)
/** 开发库位置：环境变量显式指定优先，否则用仓库内被 .gitignore 忽略的 .tmp。 */
const devDataDir =
  (process.env.MEND_DATA_DIR ?? '').trim() ||
  (process.platform === 'win32'
    ? join(devAppData, 'com.mend.app')
    : join(root, '.tmp', 'dev-vault'))

function log(message) {
  console.log(`[dev] ${message}`)
}

function powershell(script) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { encoding: 'utf8', windowsHide: true },
  )
  for (const line of (result.stdout ?? '').split(/\r?\n/)) {
    if (line.trim()) log(line.trim())
  }
}

function stopMatching(filter, label) {
  // filter 是一段 PowerShell 管道筛选，拿到进程对象后统一打印 + 结束
  const kill = dryRun ? '' : 'Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue'
  powershell(
    `${filter} | ForEach-Object { ` +
      `Write-Output ("${label} " + $_.ProcessName + " (" + $_.Id + ") " + $_.Path); ${kill} }`,
  )
}

function cleanStaleProcesses() {
  if (process.platform !== 'win32') return
  const repo = root.replace(/'/g, "''")
  // 本仓库内的旧开发宿主（target/debug/nsh-app-*-windows-host.exe）与旧打包版（Mend.exe）。
  // 只按进程名挑，避免误杀 cargo/rustc/gcc 的构建子进程。
  stopMatching(
    `Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith('${repo}', [StringComparison]::OrdinalIgnoreCase) -and ($_.ProcessName -eq 'Mend' -or $_.ProcessName -like 'nsh-app-*') }`,
    'stop',
  )
  // 残留的 nsh 开发服务器
  stopMatching('Get-Process -Name nsh -ErrorAction SilentlyContinue', 'stop nsh dev server')
}

function cleanDevSessions() {
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const dir = join(base, 'nsh', 'dev-sessions')
  if (!existsSync(dir)) return
  const names = readdirSync(dir)
  if (dryRun) {
    if (names.length > 0)
      log(`would clear ${names.length} dev-session file(s): ${names.join(', ')}`)
    return
  }
  for (const name of names) rmSync(join(dir, name), { recursive: true, force: true })
  if (names.length > 0) log(`cleared ${names.length} dev-session file(s)`)
}

if (!raw) {
  cleanStaleProcesses()
  cleanDevSessions()
}

log(`dev data dir: ${devDataDir}`)
if (process.platform === 'win32') log(`dev APPDATA:   ${devAppData}`)
if (resolve(devDataDir) === resolve(prodDataDir)) {
  log(`WARNING: 开发目录指向了正式目录 ${prodDataDir}，开发会直接改写正式版的数据`)
}
if (!dryRun) {
  mkdirSync(devDataDir, { recursive: true })
  if (process.platform === 'win32' || process.platform === 'linux')
    mkdirSync(devAppData, { recursive: true })
}

if (dryRun) {
  log('dry run: not starting nsh dev')
  process.exit(0)
}

log('starting nsh dev .')
const childEnv = { ...process.env, MEND_DATA_DIR: devDataDir }
// Windows：宿主的窗口边界、storage.json、日志、更新包都在 %APPDATA%\<app id> 下，
// 只改 MEND_DATA_DIR 拦不住它们；把 APPDATA 指到仓库内的临时目录才算真隔离。
// Linux 同理，宿主数据目录是 $XDG_DATA_HOME/<app id>。macOS 的路径挂在 HOME 下，
// 改 HOME 会连 cargo/git 一起搬，代价太大，因此只做 MEND_DATA_DIR 的数据隔离。
if (process.platform === 'win32') childEnv.APPDATA = devAppData
if (process.platform === 'linux') childEnv.XDG_DATA_HOME = devAppData
const child = spawn('nsh', ['dev', '.', ...passthrough], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: childEnv,
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
