// 生成分类图标用的 with icons Soft 3D 资源（1000 枚 MIT 图标）。
//
// 用法：node scripts/gen-soft3d-icons.mjs
// 输入来自 npm 包 @iconify-json/withicons-soft3d：
//   - icon-packs/category-icons-soft3d.json(.br)：完整包，不进 app bundle，
//     随 Release 发布，用户在设置里按需下载到数据目录；
//   - assets/category-icons-soft3d-core.json：内置常用 30 枚，随 app 打包；
//   - lib/soft3d-icons.ts：先读内置 core，再尝试叠加本地完整包。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

import { SOFT3D_CORE_NAMES } from './icon-pack-core.mjs'

const PACKAGE = '@iconify-json/withicons-soft3d'
const ROOT = resolve(import.meta.dirname, '..')
const PACK_DIR = join(ROOT, 'icon-packs')
const BAG_FILE = join(PACK_DIR, 'category-icons-soft3d.json')
const BR_FILE = `${BAG_FILE}.br`
const CORE_FILE = join(ROOT, 'assets', 'category-icons-soft3d-core.json')
const LEGACY_BAG = join(ROOT, 'assets', 'category-icons-soft3d.json')
const LEGACY_DIR = join(ROOT, 'assets', 'category-icons-soft3d')
const OUT = join(ROOT, 'lib', 'soft3d-icons.ts')
const work = join(tmpdir(), `mend-soft3d-${process.pid}`)

function run(command, args, options = {}) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options })
}

try {
  mkdirSync(work, { recursive: true })
  mkdirSync(PACK_DIR, { recursive: true })
  const [tarball] = JSON.parse(run('npm', ['pack', PACKAGE, '--pack-destination', work, '--json']))
  // 只用相对路径：Windows 上的 tar 会把 `C:\...` 的冒号当作远程主机。
  run('tar', ['-xzf', tarball.filename], { cwd: work })
  const pkg = join(work, 'package')
  const icons = JSON.parse(readFileSync(join(pkg, 'icons.json'), 'utf8'))
  const info = JSON.parse(readFileSync(join(pkg, 'info.json'), 'utf8'))

  const names = Object.keys(icons.icons).sort()
  // 与 icones.js.org 导出的 bag 完全一致：[{ name: "withicons-soft3d:xxx", svg: "..." }]
  const bag = names.map((name) => ({
    name: `withicons-soft3d:${name}`,
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" ` +
      `viewBox="0 0 24 24">${icons.icons[name].body}</svg>`,
  }))
  const fullJson = JSON.stringify(bag)
  writeFileSync(BAG_FILE, fullJson)
  // 用户下载到数据目录的文件也是压缩版：nsh fs.writeFile 单次上限 8MiB。
  writeFileSync(
    BR_FILE,
    brotliCompressSync(Buffer.from(fullJson), {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
        [constants.BROTLI_PARAM_LGWIN]: 24,
      },
    }),
  )
  const wanted = new Set(SOFT3D_CORE_NAMES.map((name) => `withicons-soft3d:${name}`))
  const core = bag.filter((item) => wanted.has(item.name))
  if (core.length !== SOFT3D_CORE_NAMES.length) {
    throw new Error(`soft3d core: expected ${SOFT3D_CORE_NAMES.length}, got ${core.length}`)
  }
  writeFileSync(CORE_FILE, JSON.stringify(core))
  // 老的整包/逐枚 SVG 目录都不再需要：整包移到 icon-packs/，内置只留 core。
  rmSync(LEGACY_BAG, { force: true })
  rmSync(LEGACY_DIR, { recursive: true, force: true })

  const lines = [
    '// 由 scripts/gen-soft3d-icons.mjs 生成，勿手改。',
    '// with icons Soft 3D（MIT，Evergrow）：内置常用 30 枚；完整 1000 枚由用户在设置里按需下载。',
    "import { signal } from 'nsh'",
    '',
    "import coreBagUrl from '../assets/category-icons-soft3d-core.json?url'",
    "import { loadIconPack, registerPackRefresher } from './icon-packs'",
    "import { SOFT3D_ICON_PREFIX, soft3dIconName } from './category-icon-key'",
    '',
    'interface BagItem {',
    '  name: string',
    '  svg: string',
    '}',
    '',
    'export interface Soft3dIcon {',
    '  /** Iconify 图标名，如 `credit-card`。 */',
    '  name: string',
    '  /** 图片的 data: URI，首次读取时才编码；给 `<Image src>`。 */',
    '  readonly url: string',
    '}',
    '',
    '/** bag 里的 `withicons-soft3d:` 前缀剥掉，短名用于搜索与存储键。 */',
    "const shortName = (full: string): string => full.slice('withicons-soft3d:'.length)",
    '',
    '/** 资源是否已解析；读它会建立依赖，加载完成后用到图标的视图自动重画。 */',
    'const ready = signal(false)',
    '',
    'let svgByName: Map<string, string> | null = null',
    'let icons: readonly Soft3dIcon[] = []',
    'const urlByName = new Map<string, string>()',
    'let loading: Promise<void> | null = null',
    '',
    '/** 先读内置 30 枚；若用户已下载完整包，则整个换成完整包。重复调用共用同一次结果。 */',
    'export function ensureSoft3dIcons(): Promise<void> {',
    '  if (loading) return loading',
    '  loading = (async () => {',
    '    const core: BagItem[] = await (await fetch(coreBagUrl)).json()',
    "    const full = await loadIconPack('category-icons-soft3d')",
    '    const bag = full?.length ? full : core',
    '    svgByName = new Map(bag.map((item) => [shortName(item.name), item.svg]))',
    '    icons = bag.map((item) => {',
    '      const name = shortName(item.name)',
    '      const svg = item.svg',
    '      return {',
    '        name,',
    '        get url() {',
    '          return dataUri(name, svg)',
    '        },',
    '      }',
    '    })',
    '    ready.set(true)',
    '  })()',
    '  return loading',
    '}',
    '',
    '/** 下载完完整包后重建索引，已打开的编辑器会自动拿到新图标。 */',
    'export function reloadSoft3dIcons(): void {',
    '  loading = null',
    '  svgByName = null',
    '  icons = []',
    '  urlByName.clear()',
    '  ready.set(false)',
    '  void ensureSoft3dIcons()',
    '}',
    "registerPackRefresher('category-icons-soft3d', reloadSoft3dIcons)",
    '',
    '/** 只给真正画出来的图标编 data: URI，并缓存，避免一次转上千枚。 */',
    'function dataUri(name: string, svg: string): string {',
    '  const cached = urlByName.get(name)',
    '  if (cached) return cached',
    '  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`',
    '  urlByName.set(name, url)',
    '  return url',
    '}',
    '',
    '/** 已加载的全部可选图标；未加载时为空数组。 */',
    'export function soft3dIcons(): readonly Soft3dIcon[] {',
    '  ready()',
    '  return icons',
    '}',
    '',
    'export { SOFT3D_ICON_PREFIX }',
    '',
    '/** 分类图标的存储键；与旧库的 Material 名 / emoji 不冲突。 */',
    'export function soft3dIconId(name: string): string {',
    '  return SOFT3D_ICON_PREFIX + name',
    '}',
    '',
    '/** 旧库的图标名返回 null，由调用方回退到 emoji。 */',
    'export function soft3dIconUrl(icon: string | null | undefined): string | null {',
    '  ready()',
    '  const name = soft3dIconName(icon)',
    '  if (!name || !svgByName) return null',
    '  const svg = svgByName.get(name)',
    '  return svg ? dataUri(name, svg) : null',
    '}',
    '',
  ]
  writeFileSync(OUT, lines.join('\n'))
  run('npx', ['prettier', '--write', OUT], { cwd: ROOT, stdio: 'ignore' })

  writeFileSync(
    join(ROOT, 'assets', 'category-icons-soft3d.NOTICE.md'),
    `# with icons Soft 3D\n\n` +
      `- 来源：https://icones.js.org/collection/withicons-soft3d\n` +
      `- 作者：${info.author?.name ?? 'Evergrow'}（${info.author?.url ?? ''}）\n` +
      `- 许可：${info.license?.title ?? 'MIT'}（${info.license?.url ?? ''}）\n` +
      `- 版本：npm ${PACKAGE} ${tarball.version}\n` +
      `- 由 \`scripts/gen-soft3d-icons.mjs\` 从 Iconify 数据生成，共 ${names.length} 枚；\n` +
      `  内置 \`assets/category-icons-soft3d-core.json\`（常用 ${core.length} 枚），\n` +
      `  完整包 \`icon-packs/category-icons-soft3d.json(.br)\` 随 Release 发布、按需下载。\n`,
  )
  console.log(`generated ${names.length} icons (${core.length} bundled) into ${PACK_DIR}`)
  console.log(`generated ${OUT}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
