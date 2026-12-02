// 生成站点图标用的 SVG Logos 资源（CC0，Gil Barbara）。
//
// 用法：node scripts/gen-site-icons.mjs
// 输入来自 npm 包 @iconify-json/logos：
//   - icon-packs/site-icons-logos.json(.br)：完整包，不进 app bundle，
//     随 Release 发布，用户在设置里按需下载到数据目录；
//   - assets/site-icons-logos-core.json：内置常用 30 枚，随 app 打包；
//   - lib/logos-icons.ts：先读内置 core，再尝试叠加本地完整包。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

import { LOGOS_CORE_NAMES } from './icon-pack-core.mjs'

const PACKAGE_VERSION = '@iconify-json/logos@1.2.21'
const ROOT = resolve(import.meta.dirname, '..')
const PACK_DIR = join(ROOT, 'icon-packs')
const BAG_FILE = join(PACK_DIR, 'site-icons-logos.json')
const BR_FILE = `${BAG_FILE}.br`
const CORE_FILE = join(ROOT, 'assets', 'site-icons-logos-core.json')
const LEGACY_BAG = join(ROOT, 'assets', 'site-icons-logos.json')
const EXTRA_FILE = join(ROOT, 'assets', 'site-icons-extra.json')
const OUT = join(ROOT, 'lib', 'logos-icons.ts')
const work = join(tmpdir(), `mend-logos-${process.pid}`)

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options })
}

try {
  mkdirSync(work, { recursive: true })
  mkdirSync(PACK_DIR, { recursive: true })
  const [tarball] = JSON.parse(
    run('npm', ['pack', PACKAGE_VERSION, '--pack-destination', work, '--json']),
  )
  // 只用相对路径：Windows 上的 tar 会把 `C:\...` 的冒号当作远程主机。
  run('tar', ['-xzf', tarball.filename], { cwd: work })
  const pkg = join(work, 'package')
  const icons = JSON.parse(readFileSync(join(pkg, 'icons.json'), 'utf8'))
  const info = JSON.parse(readFileSync(join(pkg, 'info.json'), 'utf8'))

  const names = Object.keys(icons.icons).sort()
  // 与 icones.js.org 导出的 bag 完全一致：[{ name: "logos:xxx", svg: "..." }]
  // Iconify 的 width/height 省略时按 256 处理（与 API 输出的 viewBox 一致）。
  const bag = names.map((name) => {
    const icon = icons.icons[name]
    const width = icon.width ?? 256
    const height = icon.height ?? 256
    return {
      name: `logos:${name}`,
      svg:
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" ` +
        `viewBox="0 0 ${width} ${height}">${icon.body}</svg>`,
    }
  })
  // logos 集合没有的中国品牌 / Outlook 等，沿用旧内置彩色图标（brand: 前缀），避免功能回退。
  // assets/site-icons-extra.json 是一次性从旧 site-icons-tinted 导出的烘焙版，日常无需改动。
  const extra = JSON.parse(readFileSync(EXTRA_FILE, 'utf8'))
  const all = [...bag, ...extra]
  const fullJson = JSON.stringify(all)
  writeFileSync(BAG_FILE, fullJson)
  writeFileSync(
    BR_FILE,
    brotliCompressSync(Buffer.from(fullJson), {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_LGWIN]: 24,
      },
    }),
  )
  const wanted = new Set(LOGOS_CORE_NAMES)
  const core = all.filter((item) => wanted.has(item.name))
  if (core.length !== LOGOS_CORE_NAMES.length) {
    throw new Error(`logos core: expected ${LOGOS_CORE_NAMES.length}, got ${core.length}`)
  }
  writeFileSync(CORE_FILE, JSON.stringify(core))
  rmSync(LEGACY_BAG, { force: true })

  const lines = [
    '// 由 scripts/gen-site-icons.mjs 生成，勿手改。',
    '// SVG Logos（CC0，Gil Barbara）：内置常用 30 枚；完整包由用户在设置里按需下载。',
    "import { signal } from 'nsh'",
    '',
    "import coreBagUrl from '../assets/site-icons-logos-core.json?url'",
    "import { loadIconPack, registerPackRefresher } from './icon-packs'",
    '',
    'interface BagItem {',
    '  name: string',
    '  svg: string',
    '}',
    '',
    '/** 资源是否已解析；读它会建立依赖，加载完成后用到站点图标的视图自动重画。 */',
    'const ready = signal(false)',
    '',
    'let svgByName: Map<string, string> | null = null',
    'const urlByName = new Map<string, string>()',
    'let loading: Promise<void> | null = null',
    '',
    '/** 先读内置 30 枚；若用户已下载完整包，则整个换成完整包。重复调用共用同一次结果。 */',
    'export function ensureLogosIcons(): Promise<void> {',
    '  if (loading) return loading',
    '  loading = (async () => {',
    '    const core: BagItem[] = await (await fetch(coreBagUrl)).json()',
    "    const full = await loadIconPack('site-icons-logos')",
    '    const bag = full?.length ? full : core',
    '    svgByName = new Map(bag.map((item) => [item.name, item.svg]))',
    '    ready.set(true)',
    '  })()',
    '  return loading',
    '}',
    '',
    '/** 下载完完整包后重建索引，列表里的图标会自动换成新版。 */',
    'export function reloadLogosIcons(): void {',
    '  loading = null',
    '  svgByName = null',
    '  urlByName.clear()',
    '  ready.set(false)',
    '  void ensureLogosIcons()',
    '}',
    "registerPackRefresher('site-icons-logos', reloadLogosIcons)",
    '',
    '/** 只给真正画出来的图标编 data: URI，并缓存，避免一次转几千枚。 */',
    'function dataUri(name: string, svg: string): string {',
    '  const cached = urlByName.get(name)',
    '  if (cached) return cached',
    '  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`',
    '  urlByName.set(name, url)',
    '  return url',
    '}',
    '',
    '/** 图标全名是否存在（`logos:xxx` / `brand:xxx`）；名字表随代码打包，域名匹配无需等资源加载。 */',
    `const NAMES = new Set(${JSON.stringify(all.map((item) => item.name).join(' '))}.split(' '))`,
    '',
    'export function hasLogosIcon(name: string): boolean {',
    '  return NAMES.has(name)',
    '}',
    '',
    '/** 资源加载完成后的图标 data: URI；未加载或名字不存在时为空串。 */',
    'function iconCandidates(name: string): string[] {',
    '  const candidates = [name]',
    "  if (name.startsWith('logos:') && name.endsWith('-icon')) {",
    '    candidates.push(name.slice(0, -5))',
    '  }',
    '  // 内置 core 只有常用主图标；Exact 表里的 -icon 变体在没下载完整包时回退到主图标。',
    "  if (name.startsWith('logos:google-')) candidates.push('logos:google')",
    "  if (name.startsWith('logos:microsoft-')) candidates.push('logos:microsoft')",
    '  return candidates',
    '}',
    '',
    'export function logosIconUrl(name: string): string {',
    '  ready()',
    '  for (const candidate of iconCandidates(name)) {',
    '    const svg = svgByName?.get(candidate)',
    '    if (svg) return dataUri(candidate, svg)',
    '  }',
    "  return ''",
    '}',
    '',
  ]
  writeFileSync(OUT, lines.join('\n'))
  run('npx', ['prettier', '--write', OUT], { cwd: ROOT, stdio: 'ignore' })

  writeFileSync(
    join(ROOT, 'assets', 'site-icons-logos.NOTICE.md'),
    `# SVG Logos\n\n` +
      `- 来源：https://icones.js.org/collection/logos\n` +
      `- 作者：${info.author?.name ?? 'Gil Barbara'}（${info.author?.url ?? ''}）\n` +
      `- 许可：${info.license?.title ?? 'CC0'}（${info.license?.url ?? ''}）\n` +
      `- 版本：npm ${PACKAGE_VERSION}\n` +
      `- 由 \`scripts/gen-site-icons.mjs\` 从 Iconify 数据生成，共 ${names.length} 枚；\n` +
      `- 另含 ${extra.length} 枚 logos 集合缺失的品牌（brand: 前缀，来源见 assets/site-icons-extra.NOTICE.md）；\n` +
      `  内置 \`assets/site-icons-logos-core.json\`（常用 ${core.length} 枚），\n` +
      `  完整包 \`icon-packs/site-icons-logos.json(.br)\` 随 Release 发布、按需下载。\n`,
  )
  console.log(`generated ${all.length} icons (${core.length} bundled) into ${PACK_DIR}`)
  console.log(`generated ${OUT}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
