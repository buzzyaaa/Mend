// 列表行首图标：库里缓存的真实 favicon 优先，其次是随应用打包的彩色品牌图标
// （SVG Logos，按需从 bag 加载），都没有才回退到分类图标。
//
// 视觉约定（整体 24px）：
//   - 有站点图标（真实 favicon / 品牌图标）：直接画 24px 图标本身，保留原图形状，不裁圆形、不加背景色；
//   - 没有站点图标：24px 分类色圆形底 + 22px 分类图标居中。
import { Image, View, token } from 'nsh'

import { siteIconFor } from '../lib/site-icons-cache'
import { ensureSiteIcons, siteIconForUrl } from '../lib/site-icons'
import type { Category, EntrySummary } from '../lib/types'
import { CategoryIcon } from './CategoryIcon'

/** 无站点图标时回退的分类图标尺寸；容器与站点图标统一 24px。 */
const CATEGORY_ICON_SIZE = 22

export function EntryIcon(props: { entry: EntrySummary; category: Category | null | undefined }) {
  const real = () => siteIconFor(props.entry.url)
  const brand = () => (real() ? null : siteIconForUrl(props.entry.url))
  // 首次有条目命中品牌图标时才 fetch 资源；重复调用由 logos-icons 内部去重。
  if (brand()) void ensureSiteIcons()
  const brandUrl = () => brand()?.url ?? ''
  const hasSiteIcon = () => Boolean(real() || brandUrl())
  const categoryColor = () => props.category?.color ?? token('muted')

  return (
    <View
      class={
        hasSiteIcon()
          ? 'h-[24px] w-[24px] shrink-0 items-center justify-center'
          : 'h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-full'
      }
      style={hasSiteIcon() ? undefined : { backgroundColor: categoryColor() }}
    >
      <If when={real()}>
        {(icon) => (
          <Image
            src={icon()}
            class="h-[24px] w-[24px]"
            style={{ objectFit: 'contain' }}
            accessibilityLabel={brand()?.name}
          />
        )}
      </If>
      <If when={brandUrl()}>
        {(src) => (
          <Image
            src={src()}
            class="h-[24px] w-[24px]"
            style={{ objectFit: 'contain' }}
            accessibilityLabel={brand()?.name}
          />
        )}
      </If>
      <If when={!hasSiteIcon()}>
        <CategoryIcon icon={props.category?.icon} size={CATEGORY_ICON_SIZE} />
      </If>
    </View>
  )
}
