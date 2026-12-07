// Native (nsh) icon component.
//
// SVG 来自 assets/common.icon.json（由 gen-ui-icons.mjs 从 Lucide 图标集合按需抽取），
// 运行时编成 data: URI 交给 <Image>，tintColor 按 currentColor 随主题着色。
// 图标来源表在 lib/ui-icons.tsx：换图形只改那里，不要直接改本文件或 assets/。
import { Image } from 'nsh'

import { uiIconUrl } from '../lib/ui-icon-assets'
import type { IconName } from '../lib/ui-icons'

export type { IconName } from '../lib/ui-icons'

export interface IconProps {
  name: IconName
  /** Both width and height in points (default 16). */
  size?: number
  /** The `tintColor` the SVG is recolored with (a CSS color). */
  color?: string
  /** Extra classes, e.g. layout spacing. */
  class?: string
  /** Read by screen readers; omit for decorative icons. */
  accessibilityLabel?: string
}

/** 主题色着色的 24x24 图标缩到 size（默认 16）。 */
export function Icon(props: IconProps) {
  const size = props.size ?? 16
  return (
    <Image
      src={uiIconUrl(props.name) ?? undefined}
      class={props.class}
      style={{
        width: size,
        height: size,
        tintColor: props.color,
      }}
      accessibilityLabel={props.accessibilityLabel}
    />
  )
}
