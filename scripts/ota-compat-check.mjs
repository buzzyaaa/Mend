#!/usr/bin/env node
/**
 * OTA 兼容性门禁：判断本次发布能否安全地给旧宿主下发 OTA 代码包。
 *
 * nsh 的 OTA 只换代码、不换外壳（含 Rust 原生层）。包运行在宿主的授权之下，
 * 宿主可以少给能力；首次 import 新 NSH 模块、capabilities 变更、native 层变更
 * 都必须整包重载。0.6.17 就是 capabilities 变更走了 OTA，旧宿主启动失败。
 *
 * 本脚本比对「当前 HEAD」与「上一版 release tag」的这些敏感项：
 *   1. nsh.json 的 capabilities
 *   2. native/ 与 core/ 目录（Rust 宿主与核心）
 *   3. TS/TSX 里的裸模块 import 与全局 fetch（新 NSH 模块/API）
 *   4. release.yml 的 NSH_VERSION（宿主运行时版本）
 *
 * 任一有变化 → ota_eligible=false：本次只发整包，manifest 不带 package 字段，
 * 客户端只会看到整包更新，不会拿到跑不起来的 OTA 包。全部一致 → 可以发 OTA。
 *
 * 客户端另有跳版保护（isPackageSkipTooLarge）：跨了多个 build 的 OTA 一律走
 * 整包，兜住「用户从很旧版本直接跳上来」的累积变更。两层合起来才完整。
 *
 * 用法：node scripts/ota-compat-check.mjs [base-ref]
 * 输出：key=value 行（可 >> $GITHUB_OUTPUT），诊断信息走 stderr。
 */
import { execFileSync } from 'node:child_process'

function git(args, allowFail = false) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (allowFail) return ''
    throw error
  }
}

function tagList() {
  return git(['tag', '--sort=-version:refname']).trim().split('\n').filter(Boolean)
}

/** 基准 ref：显式参数 > 当前 HEAD 之外的首个 tag（tag 推送场景）> 最新 tag。 */
function resolveBase(explicit) {
  if (explicit) return explicit
  const tags = tagList()
  const headTags = git(['tag', '--points-at', 'HEAD']).trim().split('\n').filter(Boolean)
  return tags.find((tag) => !headTags.includes(tag)) || tags[0] || ''
}

function refExists(ref) {
  return git(['rev-parse', '--verify', '--quiet', ref], true).trim() !== ''
}

function show(ref, path) {
  return git(['show', `${ref}:${path}`], true)
}

function capabilities(ref) {
  const raw = show(ref, 'nsh.json')
  if (!raw) return '{}'
  try {
    return JSON.stringify(JSON.parse(raw).capabilities ?? {})
  } catch {
    return raw
  }
}

function nshVersion(ref) {
  const raw = show(ref, '.github/workflows/release.yml')
  return raw.match(/NSH_VERSION:\s*(\S+)/)?.[1] ?? ''
}

/** Rust 目录的实质源码变化：只看 .rs 与 Cargo 依赖，忽略本 crate 版本号行。
 *  每次发版都会递增 mend-core/mend-native 的 version（Cargo.toml + Cargo.lock），
 *  这不是能力变化；只有 .rs 代码或第三方依赖变动才需要整包重载。 */
function rustSourceChange(base) {
  const diff = git(['diff', `${base}..HEAD`, '--', 'native', 'core'])
  if (!diff.trim()) return ''
  const meaningful = []
  let currentFile = ''
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) currentFile = line.slice(6)
    if (!/^[+-]/.test(line) || line.startsWith('+++') || line.startsWith('---')) continue
    // 跳过本 crate 的版本号变更（含所有 mend-* 包在锁文件里的版本行）。
    if (/^[+-]\s*version\s*=\s*"\d+\.\d+\.\d+"/.test(line)) continue
    meaningful.push(`${currentFile}: ${line.slice(0, 90)}`)
  }
  return meaningful.slice(0, 6).join(' | ')
}

/** 源码里的裸模块 import + 全局 fetch，排序后作为「用到的 NSH 模块/API」指纹。 */
function moduleFingerprint(ref) {
  const files = git(['ls-tree', '-r', '--name-only', ref, '--', '*.ts', '*.tsx'])
    .trim()
    .split('\n')
    .filter(Boolean)
  const found = new Set()
  for (const file of files) {
    const source = show(ref, file)
    for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      const spec = match[1]
      if (spec.startsWith('.') || spec.includes('/assets/')) continue
      found.add(spec)
    }
    if (/\bfetch\s*\(/.test(source)) found.add('@global:fetch')
  }
  return [...found].sort()
}

const base = resolveBase(process.argv[2])
const reasons = []

if (!base || !refExists(base)) {
  reasons.push('no valid previous release tag to compare against')
} else {
  if (capabilities(base) !== capabilities('HEAD')) reasons.push('nsh.json capabilities changed')

  const rustChange = rustSourceChange(base)
  if (rustChange) reasons.push(`native/core source changed: ${rustChange}`)

  const before = new Set(moduleFingerprint(base))
  const added = moduleFingerprint('HEAD').filter((name) => !before.has(name))
  if (added.length) reasons.push(`new NSH module/API: ${added.join(', ')}`)

  if (nshVersion(base) !== nshVersion('HEAD')) reasons.push('NSH_VERSION changed')
}

const eligible = reasons.length === 0
console.log(`ota_eligible=${eligible}`)
console.log(`ota_base=${base}`)
console.log(`ota_reason=${reasons.join('; ')}`)
console.error(
  eligible
    ? `[ota-gate] ${base} -> HEAD: no incompatible change, OTA allowed`
    : `[ota-gate] ${base} -> HEAD: OTA disabled — ${reasons.join('; ')}`,
)
