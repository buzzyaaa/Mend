#!/usr/bin/env node
/**
 * 从一个已打包好的应用目录派生「免安装版（便携模式）」zip。
 *
 * nsh package 产出的普通 zip 给 updater 用，不能带 data/；安装器也是从同一份
 * 应用目录递归复制，也不能带 data/。本脚本在应用目录里临时放入 data/README.txt
 * （便携模式的触发条件 = exe 同目录存在 data/ 目录），单独打一个 zip，再删掉
 * data/，不污染后续的整包更新与安装器构建。
 *
 * 用法：
 *   node scripts/build-portable-archive.mjs <appDir> <outZip>
 * 例：
 *   node scripts/build-portable-archive.mjs dist/Mend dist/Mend-portable-0.7.8-windows-x86_64.zip
 *
 * 依赖 PATH 上的 7z（7-Zip）；CI 的 Windows runner 已预装。产物名不要用
 * `Mend-<数字>-*`，否则会被 update-manifest 的 `Mend-[0-9]*` glob 当成更新包。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [, , appArg, zipArg] = process.argv
if (!appArg || !zipArg) {
  console.error('usage: node scripts/build-portable-archive.mjs <appDir> <outZip>')
  process.exit(2)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appDir = path.resolve(appArg)
const outZip = path.resolve(zipArg)
const dataDir = path.join(appDir, 'data')
const readme = path.join(root, 'assets', 'portable-data-README.txt')

if (!fs.existsSync(path.join(appDir, 'Mend.exe'))) {
  console.error(`${appDir}: missing Mend.exe (not an nsh Windows package?)`)
  process.exit(1)
}
if (!fs.existsSync(readme)) {
  console.error(`missing ${readme}`)
  process.exit(1)
}

function sevenzip(...args) {
  const res = spawnSync('7z', args, { encoding: 'utf8', windowsHide: true })
  if (res.error) throw res.error
  if (res.status !== 0) {
    throw new Error(`7z ${args[0]} failed (${res.status}):\n${res.stdout || ''}${res.stderr || ''}`)
  }
  return `${res.stdout || ''}${res.stderr || ''}`
}

// 上次构建可能留下旧包/旧 data/，先清干净。
fs.rmSync(dataDir, { recursive: true, force: true })
fs.rmSync(outZip, { force: true })
try {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.copyFileSync(readme, path.join(dataDir, 'README.txt'))

  sevenzip('a', '-tzip', '-mx=9', outZip, appDir, '-y')
  sevenzip('t', outZip)

  // 验收：必须带 Mend/data/README.txt，且不能混进用户数据。
  // 7z l -ba 每行形如 `2026-12-07 15:35 ....A  983  651  Mend\data\README.txt`，
  // 路径前有时间戳和属性列，取最后一段非空白字段才是路径。
  const listing = sevenzip('l', '-ba', outZip)
  const names = listing.split(/\r?\n/).map((line) => line.trim().split(/\s+/).pop() || '')
  const hasMarker = names.some((name) => /^Mend[\\/]data[\\/]README\.txt$/i.test(name))
  if (!hasMarker) throw new Error('portable zip is missing Mend/data/README.txt')
  const leaked = names.find((name) => /mend\.db|storage\.json/i.test(name))
  if (leaked) throw new Error(`portable zip accidentally contains user data: ${leaked}`)
} finally {
  // 无论成功失败都清掉 data/，别让后续安装器把便携标记装进 Program Files。
  fs.rmSync(dataDir, { recursive: true, force: true })
}

console.log(`built ${outZip} (${fs.statSync(outZip).size} bytes)`)
