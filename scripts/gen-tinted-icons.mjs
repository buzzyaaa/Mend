// 生成「预着色」图标变体：把主题色直接烘进 SVG 的 currentColor，
// 让 <Image> 不再走 tintColor（Windows 上每次绘制都要过一遍 D2D 颜色矩阵特效，
// 密码列表拖动列宽时上百个行内图标逐帧重绘，是卡顿的主因）。
//
// 用法：node scripts/gen-tinted-icons.mjs
// 主题色改动（theme.json）或行内图标集合变化后重跑；产物提交进仓库：
//   assets/icons-tinted/{name}-{rrggbb}.svg
//   components/tinted-icons.ts（按 `name|rrggbb` 索引的资产表）
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const theme = JSON.parse(readFileSync(join(root, 'theme.json'), 'utf8'))

// 列表行内按钮/复选框用到的图标（EntryCells / EntryCheckbox）。
const ICONS = [
  'archive',
  'arrow-down',
  'arrow-up',
  'check',
  'copy',
  'edit',
  'eye',
  'eye-off',
  'restore',
  'star',
  'star-filled',
  'trash',
]

// 行内图标实际取色的 token（token() 的返回值即这些十六进制值）。
const TOKENS = [
  'foreground',
  'muted-foreground',
  'primary',
  'primary-foreground',
  'destructive',
  'warning',
]

const hexes = new Set()
for (const scheme of ['light', 'dark']) {
  for (const token of TOKENS) {
    const value = theme.cssVars[scheme][token]
    if (/^#[0-9a-f]{6}$/i.test(value)) hexes.add(value.toLowerCase())
  }
}

const outDir = join(root, 'assets', 'icons-tinted')
mkdirSync(outDir, { recursive: true })
for (const file of readdirSync(outDir)) {
  if (file.endsWith('.svg')) unlinkSync(join(outDir, file))
}

const entries = []
for (const name of ICONS) {
  const svg = readFileSync(join(root, 'assets', 'icons', `${name}.svg`), 'utf8')
  if (!svg.includes('currentColor')) {
    throw new Error(`icon ${name} has no currentColor; baking would be a no-op`)
  }
  for (const hex of [...hexes].sort()) {
    const rgb = hex.slice(1)
    const file = `${name}-${rgb}.svg`
    writeFileSync(join(outDir, file), svg.replaceAll('currentColor', hex))
    entries.push({ name, rgb, file })
  }
}

const lines = [
  '// 由 scripts/gen-tinted-icons.mjs 生成：主题色已烘进 SVG，绘制时不需要 tintColor。',
  '// 不要手改；重跑脚本再生成。',
  "import type { ImageAsset } from 'nsh'",
  '',
  ...entries.map(
    (e) => `import ${e.name.replaceAll('-', '_')}_${e.rgb} from '../assets/icons-tinted/${e.file}'`,
  ),
  '',
  'export const TINTED_ICONS: Record<string, ImageAsset> = {',
  ...entries.map((e) => `  '${e.name}|${e.rgb}': ${e.name.replaceAll('-', '_')}_${e.rgb},`),
  '}',
  '',
]

writeFileSync(join(root, 'components', 'tinted-icons.ts'), lines.join('\n'))
console.log(
  `generated ${entries.length} tinted icons (${ICONS.length} icons x ${hexes.size} colors)`,
)
