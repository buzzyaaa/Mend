// 按需抽取 UI 图标：读 lib/ui-icons.tsx 的映射表，从 icon-packs/ 的 Iconify 集合里
// 只取用到的图标，生成 assets/common.icon.json（唯一会进发布包的图标数据）。
//
// 用法：node scripts/gen-ui-icons.mjs
// 换图标时只改 lib/ui-icons.tsx，然后重跑本脚本即可（SVG 自带颜色，无需预着色副本）。
// 两个完整集合 JSON 只留在仓库，任何代码都不要 import 它们，否则会被打进发布包。
import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 用 TypeScript 转译配置，脚本不再维护第二份名单。 */
function loadSources() {
  const source = readFileSync(join(root, 'lib', 'ui-icons.tsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const module = { exports: {} }
  new Function('module', 'exports', outputText)(module, module.exports)
  const map = module.exports.UI_ICON_SOURCES
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error('lib/ui-icons.tsx 没有导出 UI_ICON_SOURCES 对象')
  }
  return map
}

const packs = new Map()
function pack(id) {
  if (!packs.has(id)) {
    const data = JSON.parse(readFileSync(join(root, 'icon-packs', `${id}.json`), 'utf8'))
    if (!data.icons || !data.prefix) throw new Error(`icon-packs/${id}.json 不是 Iconify 集合`)
    packs.set(id, data)
  }
  return packs.get(id)
}

/** 解析图标或别名（Iconify 别名可以再指向别名）。 */
function resolve(data, name, seen = new Set()) {
  if (seen.has(name)) throw new Error(`icon-packs/${data.prefix} 别名成环: ${name}`)
  seen.add(name)

  const icon = data.icons[name]
  if (icon) {
    if (typeof icon.body !== 'string') throw new Error(`${data.prefix}:${name} 缺少 body`)
    return { body: icon.body, width: data.width ?? 24, height: data.height ?? 24 }
  }

  const alias = data.aliases?.[name]
  if (!alias?.parent) throw new Error(`${data.prefix}:${name} 在集合里找不到`)
  const parent = resolve(data, alias.parent, seen)
  const width = alias.width ?? parent.width
  const height = alias.height ?? parent.height
  let body = parent.body
  const transforms = []
  if (alias.rotate) transforms.push(`rotate(${alias.rotate} ${width / 2} ${height / 2})`)
  if (alias.vFlip) transforms.push(`translate(0 ${height}) scale(1 -1)`)
  if (alias.hFlip) transforms.push(`translate(${width} 0) scale(-1 1)`)
  if (transforms.length) body = `<g transform="${transforms.join(' ')}">${body}</g>`
  return { body, width, height }
}

const bag = {}
for (const [appName, source] of Object.entries(loadSources())) {
  if (!source || typeof source.pack !== 'string' || typeof source.name !== 'string') {
    throw new Error(`UI_ICON_SOURCES.${appName} 必须是 { pack, name }`)
  }
  const data = pack(source.pack)
  const { body, width, height } = resolve(data, source.name)
  if (!body.includes('currentColor')) {
    throw new Error(`${source.pack}:${source.name} 没有 currentColor，无法跟随主题染色`)
  }
  // Iconify 的 body 自带 stroke/fill，根上只给 viewBox，不再叠加默认描边，
  // 否则 lucide-extended 的 filled 图标会多出一层轮廓。
  bag[appName] =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">${body}</svg>`
}

writeFileSync(join(root, 'assets', 'common.icon.json'), JSON.stringify(bag))
console.log(`generated ${Object.keys(bag).length} UI icons into assets/common.icon.json`)
