// 由 scripts/gen-soft3d-icons.mjs 生成，勿手改。
// with icons Soft 3D（MIT，Evergrow）：内置常用 30 枚；完整 1000 枚由用户在设置里按需下载。
import { signal } from 'nsh'

import coreBagUrl from '../assets/category-icons-soft3d-core.json?url'
import { loadIconPack, registerPackRefresher } from './icon-packs'
import { SOFT3D_ICON_PREFIX, soft3dIconName } from './category-icon-key'

interface BagItem {
  name: string
  svg: string
}

export interface Soft3dIcon {
  /** Iconify 图标名，如 `credit-card`。 */
  name: string
  /** 图片的 data: URI，首次读取时才编码；给 `<Image src>`。 */
  readonly url: string
}

/** bag 里的 `withicons-soft3d:` 前缀剥掉，短名用于搜索与存储键。 */
const shortName = (full: string): string => full.slice('withicons-soft3d:'.length)

/** 资源是否已解析；读它会建立依赖，加载完成后用到图标的视图自动重画。 */
const ready = signal(false)

let svgByName: Map<string, string> | null = null
let icons: readonly Soft3dIcon[] = []
const urlByName = new Map<string, string>()
let loading: Promise<void> | null = null

/** 先读内置 30 枚；若用户已下载完整包，则整个换成完整包。重复调用共用同一次结果。 */
export function ensureSoft3dIcons(): Promise<void> {
  if (loading) return loading
  loading = (async () => {
    const core: BagItem[] = await (await fetch(coreBagUrl)).json()
    const full = await loadIconPack('category-icons-soft3d')
    const bag = full?.length ? full : core
    svgByName = new Map(bag.map((item) => [shortName(item.name), item.svg]))
    icons = bag.map((item) => {
      const name = shortName(item.name)
      const svg = item.svg
      return {
        name,
        get url() {
          return dataUri(name, svg)
        },
      }
    })
    ready.set(true)
  })()
  return loading
}

/** 下载完完整包后重建索引，已打开的编辑器会自动拿到新图标。 */
export function reloadSoft3dIcons(): void {
  loading = null
  svgByName = null
  icons = []
  urlByName.clear()
  ready.set(false)
  void ensureSoft3dIcons()
}
registerPackRefresher('category-icons-soft3d', reloadSoft3dIcons)

/** 只给真正画出来的图标编 data: URI，并缓存，避免一次转上千枚。 */
function dataUri(name: string, svg: string): string {
  const cached = urlByName.get(name)
  if (cached) return cached
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
  urlByName.set(name, url)
  return url
}

/** 已加载的全部可选图标；未加载时为空数组。 */
export function soft3dIcons(): readonly Soft3dIcon[] {
  ready()
  return icons
}

export { SOFT3D_ICON_PREFIX }

/** 分类图标的存储键；与旧库的 Material 名 / emoji 不冲突。 */
export function soft3dIconId(name: string): string {
  return SOFT3D_ICON_PREFIX + name
}

/** 旧库的图标名返回 null，由调用方回退到 emoji。 */
export function soft3dIconUrl(icon: string | null | undefined): string | null {
  ready()
  const name = soft3dIconName(icon)
  if (!name || !svgByName) return null
  const svg = svgByName.get(name)
  return svg ? dataUri(name, svg) : null
}
