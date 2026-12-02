// 分类图标：新库存 `soft3d:<icon-name>`，直接画随应用打包的彩色 SVG；
// 旧库里的 Material 名 / 空值仍走 emoji 回退，历史数据无需迁移。
import { Image, Text, View } from 'nsh'

import { categoryEmoji } from '../lib/category-icons'
import { soft3dIconName } from '../lib/category-icon-key'
import { ensureSoft3dIcons, soft3dIconUrl } from '../lib/soft3d-icons'

export function CategoryIcon(props: {
  icon: string | null | undefined
  size?: number
  class?: string
  /** 分类底色上的圆角容器；列表/侧栏共用同一视觉。 */
  tile?: boolean
}) {
  const size = props.size ?? 18
  // 只有库里真的用了 soft3d: 图标才触发资源加载；其它分类一次 fetch 都不会发生。
  if (soft3dIconName(props.icon)) void ensureSoft3dIcons()
  const url = () => soft3dIconUrl(props.icon)
  const glyph = (
    <If when={url()}>
      {(src) => (
        <Image
          src={src()}
          class={props.class}
          style={{ width: size, height: size }}
          accessibilityLabel={props.icon ?? undefined}
          testID={props.icon ? `category-icon-${props.icon}` : undefined}
        />
      )}
    </If>
  )
  const fallback = (
    <If when={!url()}>
      <Text
        class={props.class}
        style={{ fontSize: Math.max(11, Math.round(size * 0.78)) }}
        testID="category-icon-emoji"
      >
        {categoryEmoji(props.icon)}
      </Text>
    </If>
  )
  if (!props.tile)
    return (
      <>
        {glyph}
        {fallback}
      </>
    )
  return (
    <View class="items-center justify-center" style={{ width: size + 8, height: size + 8 }}>
      {glyph}
      {fallback}
    </View>
  )
}
