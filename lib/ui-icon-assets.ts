// UI 图标运行时加载：assets/common.icon.json 由 gen-ui-icons.mjs 从 Iconify 集合按需抽取。
// 数据 URI 只给真正画出来的图标编码并缓存，避免一次性转换几十张 SVG。
import { signal } from 'nsh'

import commonBagUrl from '../assets/common.icon.json?url'
import type { IconName } from './ui-icons'

const ready = signal(false)

let svgByName: Map<string, string> | null = null
const urlByName = new Map<string, string>()
let loading: Promise<void> | null = null

/** 重复调用共用一次加载；读 ready() 的视图会在加载完成后自动重画。 */
export function ensureUIIcons(): Promise<void> {
  if (loading) return loading
  loading = (async () => {
    const bag = (await (await fetch(commonBagUrl)).json()) as Record<string, string>
    svgByName = new Map(Object.entries(bag))
    ready.set(true)
  })()
  return loading
}

// 启动时就拉取，避免首帧所有图标空白。
void ensureUIIcons()

function dataUri(name: string, svg: string): string {
  const cached = urlByName.get(name)
  if (cached) return cached
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`
  urlByName.set(name, url)
  return url
}

/** 语义图标名 → 可直接给 <Image src> 的 data: URI；未加载完返回 null。 */
export function uiIconUrl(name: IconName): string | null {
  ready()
  if (!svgByName) return null
  const svg = svgByName.get(name)
  return svg ? dataUri(name, svg) : null
}
