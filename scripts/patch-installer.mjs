#!/usr/bin/env node
/**
 * 给 `nsh package --target windows` 生成的 Inno Setup 脚本打补丁。
 *
 * nsh 只会写一份固定脚本：输出名是 `Mend-setup.exe`，且没有 [Languages] 段，
 * 于是安装/卸载界面永远只有英文。这里在重新编译前改两处：
 *   1. OutputBaseFilename=Mend-<version>-setup —— 发布资产带版本号；
 *      CNB 变体（第三参 cnb）输出 Mend-cnb-<version>-setup，两种安装器并存；
 *   2. [Languages] 加入英文 + 简体中文，ShowLanguageDialog=yes —— 第一步选语言；
 *      LanguageDetectionMethod=uilanguage 按系统 UI 语言预选；
 *      UsePreviousLanguage=yes 让升级安装沿用上次语言，卸载界面也用安装时选的语言。
 *   3. Compression=lzma2/ultra64：nsh 生成的是默认 lzma2，实测整包再小约 1.8MB；
 *   4. 把仓库内的 installer/ChineseSimplified.isl 拷到 .iss 同目录，按相对路径引用。
 *      GitHub runner 自带的 Inno Setup 没有这份非官方翻译，放在仓库里最稳。
 *
 * 用法：node scripts/patch-installer.mjs <Mend.iss> [version] [cnb]
 * 版本省略时读仓库根 nsh.json 的 version。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [, , issArg, versionArg, variantArg] = process.argv
if (variantArg && variantArg !== 'cnb') {
  console.error('variant must be "cnb" when provided')
  process.exit(2)
}
if (!issArg) {
  console.error('usage: node scripts/patch-installer.mjs <Mend.iss> [version]')
  process.exit(2)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const config = JSON.parse(fs.readFileSync(path.join(root, 'nsh.json'), 'utf8'))
const version = versionArg ?? config.version
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`invalid version: ${version}`)
  process.exit(2)
}

const issPath = path.resolve(issArg)
const islSource = path.join(root, 'installer', 'ChineseSimplified.isl')
if (!fs.existsSync(islSource)) {
  console.error(`missing ${islSource}`)
  process.exit(1)
}
// Inno Setup 从脚本所在目录解析相对路径，语言文件必须跟 .iss 放在一起。
fs.copyFileSync(islSource, path.join(path.dirname(issPath), 'ChineseSimplified.isl'))

const source = fs.readFileSync(issPath, 'utf8')
const lines = source
  .replace(/\r\n?/g, '\n')
  .split('\n')
  .map((line) =>
    line.replace(/compiler:Languages\\ChineseSimplified\.isl/g, 'ChineseSimplified.isl'),
  )

const setupAt = lines.findIndex((line) => /^\[Setup\]\s*$/i.test(line))
if (setupAt < 0) {
  console.error(`${issPath}: missing [Setup] section (not an nsh-generated script?)`)
  process.exit(1)
}

const outputName = variantArg === 'cnb' ? `Mend-cnb-${version}-setup` : `Mend-${version}-setup`
const outputAt = lines.findIndex((line) => /^OutputBaseFilename=/i.test(line))
if (outputAt >= 0) {
  lines[outputAt] = `OutputBaseFilename=${outputName}`
} else {
  lines.splice(setupAt + 1, 0, `OutputBaseFilename=${outputName}`)
}
// Inno Setup 6 默认的 lzma2 用普通字典；ultra64（64MB 字典 + 更深的匹配搜索）
// 对这份 80MB 的 Mend/ 目录能再压掉约 1.8MB，安装端解压开销可接受。
const compressionAt = lines.findIndex((line) => /^Compression=/i.test(line))
if (compressionAt >= 0) {
  lines[compressionAt] = 'Compression=lzma2/ultra64'
} else {
  lines.splice(setupAt + 1, 0, 'Compression=lzma2/ultra64')
}
for (const directive of [
  'ShowLanguageDialog=yes',
  'LanguageDetectionMethod=uilanguage',
  'UsePreviousLanguage=yes',
]) {
  const key = directive.split('=')[0]
  if (!lines.some((line) => new RegExp(`^${key}=`, 'i').test(line))) {
    lines.splice(setupAt + 1, 0, directive)
  }
}

if (!lines.some((line) => /^\[Languages\]/i.test(line))) {
  const tasksAt = lines.findIndex((line) => /^\[Tasks\]/i.test(line))
  const insertAt = tasksAt >= 0 ? tasksAt : lines.length
  lines.splice(
    insertAt,
    0,
    ...[
      '',
      '[Languages]',
      'Name: "en"; MessagesFile: "compiler:Default.isl"',
      'Name: "zh"; MessagesFile: "ChineseSimplified.isl"',
      '',
    ],
  )
}

/**
 * 清掉 0.6.10 / 0.6.11 的 CNB 包（当时用 `--name Mend.cnb` 打包）留下的应用身份。
 *
 * 那一版的安装器把 exe、快捷方式、卸载项全写成 `Mend.cnb`，但快捷方式的
 * AppUserModelID 与正式版同为 `com.mend.app`。覆盖安装只增不删 [Icons] 条目，
 * 于是系统里会同时存在 `Mend.lnk` 与 `Mend.cnb.lnk` 两个同 AUMID 的快捷方式；
 * Windows 任务栏按 AUMID 解析时可能挑中旧的那个——名字显示 `Mend.cnb`，
 * 图标又按它指向的 `Mend.cnb.exe` 去取（文件已被新包覆盖删除），最后退回
 * 通用图标。清理这三处即可让任务栏回到 Mend 身份。
 */
const legacyDeletes = [
  'Type: files; Name: "{app}\\Mend.cnb.exe"',
  'Type: files; Name: "{app}\\Mend-cnb.exe"',
  'Type: files; Name: "{autoprograms}\\Mend.cnb.lnk"',
  'Type: files; Name: "{autodesktop}\\Mend.cnb.lnk"',
  'Type: files; Name: "{userappdata}\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Mend.cnb.lnk"',
]
const installDeleteAt = lines.findIndex((line) => /^\[InstallDelete\]\s*$/i.test(line))
if (installDeleteAt >= 0) {
  // nsh 自己生成了 [InstallDelete]（清 {app}\nsh），追加到该段末尾。
  let tail = installDeleteAt + 1
  while (tail < lines.length && !/^\[/.test(lines[tail])) tail += 1
  lines.splice(tail, 0, ...legacyDeletes, '')
} else {
  const filesAt = lines.findIndex((line) => /^\[Files\]\s*$/i.test(line))
  const insertAt = filesAt >= 0 ? filesAt : lines.length
  lines.splice(insertAt, 0, '', '[InstallDelete]', ...legacyDeletes, '')
}

fs.writeFileSync(issPath, `${lines.join('\n')}\n`, 'utf8')
console.log(
  `patched ${issPath}: OutputBaseFilename=${outputName}, Setup Language (en / zh), lzma2/ultra64, legacy Mend.cnb cleanup`,
)
