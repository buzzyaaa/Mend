// 列表行首图标：库里缓存的真实 favicon 优先，其次是随应用打包的彩色品牌图标
// （SVG Logos，按需从 bag 加载），都没有才回退到分类图标。
import { Image, View, token } from 'nsh'

import { siteIconFor } from '../lib/site-icons-cache'
import { ensureSiteIcons, siteIconForUrl } from '../lib/site-icons'
import type { Category, EntrySummary } from '../lib/types'
import { CategoryIcon } from './CategoryIcon'

export function EntryIcon(props: { entry: EntrySummary; category: Category | null | undefined }) {
  const real = () => siteIconFor(props.entry.url)
  const brand = () => (real() ? null : siteIconForUrl(props.entry.url))
  // 首次有条目命中品牌图标时才 fetch 资源；重复调用由 logos-icons 内部去重。
  if (brand()) void ensureSiteIcons()
  const brandUrl = () => brand()?.url ?? ''
  const categoryColor = () => props.category?.color ?? token('muted')

  return (
    <View
      class="h-8 w-8 shrink-0 items-center justify-center rounded-lg"
      style={{ backgroundColor: categoryColor() }}
    >
      <If when={real()}>{(icon) => <Image src={icon()} style={{ width: 20, height: 20 }} />}</If>
      <If when={brandUrl()}>
        {(src) => (
          <Image src={src()} accessibilityLabel={brand()?.name} style={{ width: 18, height: 18 }} />
        )}
      </If>
      <If when={!real() && !brandUrl()}>
        <CategoryIcon icon={props.category?.icon} size={18} />
      </If>
    </View>
  )
}
