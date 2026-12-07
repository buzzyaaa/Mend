#!/usr/bin/env node
// 从整份 CHANGELOG 中抽出指定版本的单节，作为 `nsh update-manifest --notes` 的输入。
// 应用内更新弹窗只该显示当前版本内容；把完整 CHANGELOG 塞进清单会把历史版本一起滚出来。
// 用法：node scripts/latest-changelog-notes.mjs [CHANGELOG.md] [out.md] [version]
// version 省略时读取 nsh.json 的 version。

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const [changelogPath = 'CHANGELOG.md', outPath = '.tmp/update-notes.md', versionArg = ''] =
  process.argv.slice(2)

const version = (versionArg || JSON.parse(readFileSync('nsh.json', 'utf8')).version || '')
  .trim()
  .replace(/^v/i, '')
if (!version) throw new Error('missing release version')

const VERSION_HEADING =
  /^(#{1,6})\s+\[?(?:v)?(\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?)\]?(?:\s+[-–]\s+.*)?$/
const MARKDOWN_HEADING = /^(#{1,6})\s+/

const lines = readFileSync(changelogPath, 'utf8').trim().split(/\r?\n/)
const headings = lines.map((line) => {
  const raw = line.trim()
  return {
    level: MARKDOWN_HEADING.exec(raw)?.[1].length ?? 0,
    version: VERSION_HEADING.exec(raw)?.[2] ?? '',
  }
})

const start = headings.findIndex((item) => item.version === version)
if (start < 0) {
  throw new Error(`version ${version} not found in ${changelogPath}`)
}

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

const section = lines.slice(start, end).join('\n').trim()
if (!section) throw new Error(`version ${version} has empty notes in ${changelogPath}`)

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, `${section}\n`, 'utf8')
console.log(`${outPath}: ${version} (${section.split('\n').length} lines)`)
