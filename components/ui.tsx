import { cleanup, computed, effect, signal, Text, token, View } from 'nsh'
import type { JSX, ViewStyle } from 'nsh'
import {
  Button,
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  Input,
  Menu,
  MenuItem,
  Switch,
  Tab,
  Tabs,
  Tooltip,
  type SelectItem,
} from 'nsh/base'
import { t } from 'nsh/i18n'

import { PANEL_METRICS } from '../lib/panel-metrics'
import { touchActivity } from '../lib/state'

import { Icon, type IconName } from './Icon'
import { LiquidGlass } from './LiquidGlass'
import { ToastHost } from './ToastHost'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'primary-ghost' | 'danger' | 'danger-ghost'

const BUTTON_CLASS: Record<ButtonVariant, string> = {
  primary:
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 text-primary-foreground ' +
    'transition hover:opacity-90 active:opacity-75 disabled:opacity-45',
  secondary:
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md border border-border bg-card px-2.5 ' +
    'text-foreground transition hover:bg-accent active:opacity-75 disabled:opacity-45',
  ghost:
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md px-2.5 text-foreground ' +
    'transition hover:bg-accent active:opacity-75 disabled:opacity-45',
  /** 无底色、仅用主色文字的轻量按钮，适合字段标签旁的次要操作。 */
  'primary-ghost':
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md px-2.5 text-primary ' +
    'transition hover:opacity-75 active:opacity-60 disabled:opacity-45',
  danger:
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md bg-destructive px-2.5 ' +
    'text-white transition hover:opacity-90 active:opacity-75 disabled:opacity-45',
  /** 危险动作的轻量版：只把文字/图标染红，不铺满底色，适合工具栏里的小按钮。 */
  'danger-ghost':
    'h-8 flex-row items-center justify-center gap-1.5 rounded-md px-2.5 text-destructive ' +
    'transition hover:bg-destructive/10 active:opacity-75 disabled:opacity-45',
}

/** 所有文字按钮统一的小手光标；禁用态由 Button 的 disabled 变体接管。 */
const BUTTON_CURSOR = 'cursor-pointer disabled:cursor-not-allowed'

/** nsh 的 `Dialog` 在桌面把 popup 放在透明层的左上角，且默认没有遮罩视图。
 *  所有弹窗统一加这两个类：popup 居中 + 半透明遮罩。 */
export const MODAL_CLASS = 'm-auto'
export const MODAL_BACKDROP_CLASS = 'bg-black/50'

/** nsh 的 hex 在不透明时是 `#RRGGBB`，带透明度时是 `#RRGGBBAA`；统一转大写。 */
export function hexColor(value: string): string {
  return value.trim().toUpperCase()
}

/** 所有输入型控件（输入框 / 下拉 / 颜色字段 / 搜索框）共用的半透明底：
 *  与 `SoftButton` 同一套主题 token，hover 浅主色、聚焦主色描边，夜间模式自动适配。 */
export const SOFT_FIELD_CLASS =
  'border border-border/60 bg-card/50 text-foreground transition hover:bg-primary/10 focus:border-primary/50'

/** 分类颜色选择器：饱和度/明度区域 + 色相 + 不透明度 + 十六进制输入。
 *  受控组件：值来自调用方 signal，改动经 `onChange` 回写（带透明度时是 8 位 hex）。 */
export function ColorPickerControl(props: {
  value: string
  onChange: (color: string) => void
  class?: string
}) {
  return (
    <ColorPicker
      value={props.value}
      format="hex"
      onChange={({ value }) => props.onChange(hexColor(value))}
      class={props.class ?? 'gap-1.5'}
    >
      <ColorArea
        accessibilityLabel={t('category.color')}
        class="h-20"
        panelClass="rounded-md"
        thumbClass="h-3.5 w-3.5 rounded-full border-2 border-white"
        fillThumb
      />
      {/* 每个滑块上方各写一行说明，避免只靠无障碍标签区分色相与透明度。 */}
      <Text class="text-[11px] text-muted-foreground">{t('category.colorLabel')}</Text>
      <View class="flex-row items-center gap-2">
        <ColorSlider
          colorSpace="hsl"
          channel="hue"
          accessibilityLabel={t('category.color')}
          class="h-6 flex-1 justify-center px-2"
          trackClass="h-2.5 rounded-full"
          thumbClass="h-3.5 w-3.5 rounded-full border-2 border-white"
          fillThumb
        />
        <ColorField
          format="hex"
          accessibilityLabel={t('common.hex')}
          class={`h-7 w-24 rounded-md px-2 text-right text-[11px] ${SOFT_FIELD_CLASS}`}
        />
      </View>
      <Text class="text-[11px] text-muted-foreground">{t('category.opacityLabel')}</Text>
      {/* 透明度：轨道透出棋盘格，拖到 0 时分组底色完全透明。 */}
      <View class="flex-row items-center gap-2">
        <ColorSlider
          channel="alpha"
          accessibilityLabel={t('category.opacity')}
          class="h-6 flex-1 justify-center px-2"
          trackClass="h-2.5 rounded-full"
          thumbClass="h-3.5 w-3.5 rounded-full border-2 border-white"
          fillThumb
          checkerboardColor={token('muted')}
          checkerboardSize={4}
        />
        <ColorField
          channel="alpha"
          accessibilityLabel={t('category.opacity')}
          class={`h-7 w-24 rounded-md px-2 text-right text-[11px] ${SOFT_FIELD_CLASS}`}
        />
      </View>
    </ColorPicker>
  )
}

export function ActionButton(props: {
  label?: string
  variant?: ButtonVariant
  icon?: IconName
  onPress?: () => void
  disabled?: boolean
  class?: string
  /** 覆盖默认左右内边距（默认 px-2.5）；用于按内容自宽的紧凑按钮。 */
  paddingClass?: string
  accessibilityLabel?: string
  testID?: string
}) {
  // nsh 只在 JSX 属性表达式里追踪 signal；写成 const 快照会让 variant 停在首次渲染，
  // 视图切换时激活态不会跟着变。统一包成函数在 JSX 里调用。
  const variant = () => props.variant ?? 'secondary'
  const base = () =>
    props.paddingClass
      ? BUTTON_CLASS[variant()].replace('px-2.5', props.paddingClass)
      : BUTTON_CLASS[variant()]
  return (
    <Button
      class={`${base()} ${BUTTON_CURSOR} ${props.class ?? ''}`}
      onPress={
        props.onPress
          ? () => {
              touchActivity()
              props.onPress?.()
            }
          : undefined
      }
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
    >
      <View class="flex-row items-center justify-center gap-1.5">
        {props.icon ? (
          <Icon
            name={props.icon}
            size={14}
            color={
              variant() === 'primary'
                ? token('primary-foreground')
                : variant() === 'primary-ghost'
                  ? token('primary')
                  : variant() === 'danger'
                    ? '#ffffff'
                    : variant() === 'danger-ghost'
                      ? token('destructive')
                      : token('foreground')
            }
          />
        ) : null}
        {props.label ? (
          <Text
            class={
              variant() === 'primary'
                ? 'text-xs font-medium text-primary-foreground'
                : variant() === 'primary-ghost'
                  ? 'text-xs font-medium text-primary'
                  : variant() === 'danger'
                    ? 'text-xs font-medium text-white'
                    : variant() === 'danger-ghost'
                      ? 'text-xs font-medium text-destructive'
                      : 'text-xs font-medium text-foreground'
            }
          >
            {props.label}
          </Text>
        ) : null}
      </View>
    </Button>
  )
}

/** 统一按钮：半透明底色 + 主色激活态，兼容点击 / 菜单触发 / toggle / 纯图标。
 *
 *  - 有文字：圆角矩形，左右内边距固定 15px；
 *  - 只有图标：32×32 圆角正方形，四边等距；
 *  - 占满空间（w-full / flex-1）时内容居中。
 *  底色、描边与文字全部走主题 token 的 alpha 变体，深浅色模式自动适配。 */
export function SoftButton(props: {
  label?: string
  icon?: IconName
  /** 任意前置视觉（SelectField 的分类图标等），与 icon 互斥、优先 icon。 */
  leading?: JSX.Element
  active?: boolean
  tone?: 'default' | 'primary' | 'danger' | 'warning'
  onPress?: () => void
  disabled?: boolean
  class?: string
  style?: ViewStyle
  testID?: string
  accessibilityLabel?: string
  tooltip?: string
  iconSize?: number
  iconColor?: string
  /** 仅在需要打破默认 15px 左右内边距时传入。 */
  paddingClass?: string
  /** 圆形纯图标按钮：32×32 → 36×36，全圆角；仍保留 tooltip / testID。 */
  round?: boolean
}) {
  const tone = () => props.tone ?? 'default'
  const active = () => !!props.active || tone() === 'primary'
  const fgToken = () =>
    active()
      ? 'primary'
      : tone() === 'danger'
        ? 'destructive'
        : tone() === 'warning'
          ? 'warning'
          : 'foreground'
  const fgClass = () =>
    active()
      ? 'text-primary'
      : tone() === 'danger'
        ? 'text-destructive'
        : tone() === 'warning'
          ? 'text-warning'
          : 'text-foreground'
  const bgClass = () =>
    active()
      ? 'bg-primary/20'
      : tone() === 'danger'
        ? 'bg-destructive/10'
        : tone() === 'warning'
          ? 'bg-warning/10'
          : 'bg-card/60'
  const hoverClass = () =>
    active()
      ? 'hover:bg-primary/25'
      : tone() === 'danger'
        ? 'hover:bg-destructive/15'
        : tone() === 'warning'
          ? 'hover:bg-warning/15'
          : 'hover:bg-primary/10'
  const iconOnly = !props.label && !props.leading
  const shape = props.round
    ? 'h-9 w-9 shrink-0 rounded-full'
    : iconOnly
      ? 'h-8 w-8 rounded-lg'
      : `h-8 flex-row items-center justify-center rounded-lg ${props.paddingClass ?? 'px-[15px]'}`
  const tipText = () => props.tooltip ?? (iconOnly ? props.accessibilityLabel : undefined)
  return (
    <Button
      class={
        `${shape} flex-row items-center justify-center gap-1.5 border border-border/60 text-xs font-medium ` +
        `${fgClass()} ${bgClass()} ${hoverClass()} transition active:opacity-75 ` +
        `${BUTTON_CURSOR} disabled:opacity-45 ${props.class ?? ''}`
      }
      style={props.style}
      onPress={
        props.onPress
          ? () => {
              touchActivity()
              props.onPress?.()
            }
          : undefined
      }
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      tooltip={
        tipText() ? (
          <Tooltip
            placement="top"
            delay={350}
            class="rounded-md border border-border bg-popover px-2 py-1 shadow-md"
          >
            <Text class="text-[11px] text-popover-foreground">{tipText()}</Text>
          </Tooltip>
        ) : undefined
      }
    >
      {props.icon ? (
        <Icon
          name={props.icon}
          size={props.iconSize ?? 14}
          color={props.iconColor ?? token(fgToken())}
        />
      ) : (
        (props.leading ?? null)
      )}
      {props.label ? (
        <Text class={`text-xs font-medium ${fgClass()}`} style={{ numberOfLines: 1 }}>
          {props.label}
        </Text>
      ) : null}
    </Button>
  )
}

export function IconButton(props: {
  icon: IconName
  label: string
  onPress?: () => void
  disabled?: boolean
  active?: boolean
  size?: number
  class?: string
  style?: ViewStyle
  testID?: string
  /** 图标色，不传时按 `tone` / `active` 取主题色（星标这类有状态的图标用 tone 上色）。 */
  iconColor?: string
  /** 语义色：删除类红、星标类黄；悬停底色用同族浅色 tint，图标保持语义色。 */
  tone?: 'destructive' | 'warning'
}) {
  // Button 没有 onMouseEnter/Leave（ComponentHostProps 不含），外层 View 的
  // mouseenter 含子视图，用它驱动悬停态：图标色随悬停提亮，底色走 hover: 类。
  const hovered = signal(false)
  const toneColor = () =>
    props.tone === 'destructive'
      ? token('destructive')
      : props.tone === 'warning'
        ? token('warning')
        : null
  const baseColor = () =>
    props.iconColor ?? toneColor() ?? token(props.active ? 'foreground' : 'muted-foreground')
  const hoverColor = () => props.iconColor ?? toneColor() ?? token('foreground')
  // 悬停反馈要「一眼可见」：accent(#e8efff) 与页面背景(#f4f6ff)/卡片(#fff) 几乎同色，
  // 单换底色在小图标上根本看不出来。改用主色浅底 + 同族淡描边，语义按钮用 destructive/warning
  // 同族浅底 + 描边；图标本身在 hovered 时从 muted 提亮到 foreground/语义色。
  const hoverBg = props.disabled
    ? ''
    : props.tone === 'destructive'
      ? 'hover:bg-destructive/20 hover:ring-1 hover:ring-destructive/30 '
      : props.tone === 'warning'
        ? 'hover:bg-warning/20 hover:ring-1 hover:ring-warning/30 '
        : props.active
          ? 'hover:bg-primary/25 hover:ring-1 hover:ring-primary/30 '
          : 'hover:bg-primary/15 hover:ring-1 hover:ring-primary/30 '
  return (
    <View
      class={
        'h-7 w-7 items-center justify-center rounded-md transition ' +
        (props.active ? 'bg-accent ' : '') +
        hoverBg +
        (props.disabled ? 'cursor-not-allowed ' : props.onPress ? 'cursor-pointer ' : '') +
        (props.class ?? '')
      }
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      style={props.style}
    >
      <Button
        testID={props.testID}
        class="h-full w-full cursor-pointer items-center justify-center rounded-md active:opacity-70 disabled:cursor-not-allowed disabled:opacity-35"
        onPress={
          props.onPress
            ? () => {
                touchActivity()
                props.onPress?.()
              }
            : undefined
        }
        disabled={props.disabled}
        accessibilityLabel={props.label}
        tooltip={
          <Tooltip
            placement="top"
            delay={350}
            class="rounded-md border border-border bg-popover px-2 py-1 shadow-md"
          >
            <Text class="text-[11px] text-popover-foreground">{props.label}</Text>
          </Tooltip>
        }
      >
        <Icon
          name={props.icon}
          size={props.size ?? 16}
          color={hovered() && !props.disabled ? hoverColor() : baseColor()}
        />
      </Button>
    </View>
  )
}

/** 单元格截断文字的悬停完整内容气泡：列表里省略号裁掉的部分靠它读全。
 *  长备注允许换行到 8 行，气泡宽度封顶避免铺满屏幕。 */
export function fullTextTip(text: string): JSX.Element {
  return (
    <Tooltip
      placement="top"
      delay={350}
      testID="full-text-tip"
      class="max-w-[320px] rounded-md border border-border bg-popover px-2 py-1 shadow-md"
    >
      <Text class="text-[11px] text-popover-foreground" style={{ numberOfLines: 8 }}>
        {text}
      </Text>
    </Tooltip>
  )
}

export function Field(props: {
  label: string
  hint?: string
  icon?: IconName
  /** 标签行右侧的操作区（例如「存为预设」文字按钮）。 */
  action?: JSX.Element
  children: JSX.Element
  class?: string
}) {
  return (
    <View class={`gap-1 ${props.class ?? ''}`}>
      <View class="flex-row items-center gap-1.5">
        {props.icon ? <Icon name={props.icon} size={13} color={token('primary')} /> : null}
        <Text class="text-xs font-medium text-muted-foreground">{props.label}</Text>
        {props.action ? (
          <>
            <View class="flex-1" />
            {props.action}
          </>
        ) : null}
      </View>
      {props.children}
      {props.hint ? <Text class="text-[11px] text-muted-foreground">{props.hint}</Text> : null}
    </View>
  )
}

/** 输入框文字与背景的着色约定（实测于 nsh 0.5.x / Windows）：
 *
 *  - 文字色必须走 `class` 里的 `text-foreground`／`placeholder:text-muted-foreground`，
 *    写进 `style.color` 只作用于外层容器、够不到内部文本框。
 *
 *  高度统一为 32（`h-8`），与 `ActionButton`／`SelectField` 的触发器同高，
 *  这样「输入框 + 按钮」并排时不会一高一矮（预设弹窗那行就是这个问题）。
 *  多行输入自己带 `style.height`，不套 `h-8`。 */
const INPUT_CLASS = `w-full rounded-md px-2.5 text-xs text-foreground placeholder:text-muted-foreground ${SOFT_FIELD_CLASS}`
/** 外套 Scroll 的多行输入框用：边框与底色交给外层容器，否则会出现「框里还有一个框」。 */
const INPUT_FRAMELESS_CLASS =
  'w-full bg-transparent px-2.5 text-xs text-foreground placeholder:text-muted-foreground'

export function TextField(props: {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  multiline?: boolean
  autoFocus?: boolean
  maxLength?: number
  onSubmit?: () => void
  /** 失焦回调；行内编辑用它做「失焦即保存」。 */
  onBlur?: () => void
  /** 多行输入框内容高度变化（用于外套 Scroll 时让输入框自适应高度）。 */
  onContentSizeChange?: (event: { size: { width: number; height: number } }) => void
  /** 多行输入框自带的滚动条；外套 Scroll 时关掉，避免出现两条滚动条。 */
  scrollbar?: boolean
  /** 不要自带边框/底色：外层容器（如 Scroll）已经有框了。 */
  frameless?: boolean
  class?: string
  style?: Record<string, unknown>
  accessibilityLabel?: string
  autoComplete?: string
  disabled?: boolean
  testID?: string
}) {
  return (
    <Input
      testID={props.testID}
      value={props.value}
      onChange={(event) => {
        touchActivity()
        props.onChange(event.value)
      }}
      onBlur={props.onBlur ? () => props.onBlur?.() : undefined}
      onContentSizeChange={props.onContentSizeChange}
      scrollbar={props.scrollbar}
      placeholder={props.placeholder}
      multiline={!!props.multiline}
      autoFocus={props.autoFocus}
      maxLength={props.maxLength}
      readonly={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      // The generated types narrow autoComplete to a union; the app only uses
      // standard values and the native side ignores unknown ones.
      autoComplete={props.autoComplete as never}
      onSubmit={props.onSubmit ? () => props.onSubmit?.() : undefined}
      class={`${props.frameless ? INPUT_FRAMELESS_CLASS : INPUT_CLASS} ${props.multiline ? '' : 'h-8'} ${props.class ?? ''}`}
      style={{
        fontSize: 12,
        ...props.style,
      }}
    />
  )
}

/** 密码输入框（原生 `Input`，明文显示）。
 *
 * 离线自用软件，按用户要求直接明文显示、不再用 `masked` 圆点掩码，也不叠加浮层，
 * 以保证输入法、光标、点击体验与原生一致。`reveal` 保留为可选参数（兼容旧调用），
 * 但当前始终明文；如需隐藏可在调用处自行处理。 */
export function PasswordField(props: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  reveal?: boolean
  autoFocus?: boolean
  autoComplete?: string
  onSubmit?: () => void
  accessibilityLabel?: string
  class?: string
}) {
  return (
    <Input
      value={props.value}
      onChange={(event) => {
        touchActivity()
        props.onChange(event.value)
      }}
      placeholder={props.placeholder}
      autoFocus={props.autoFocus}
      autoComplete={props.autoComplete as never}
      onSubmit={props.onSubmit ? () => props.onSubmit?.() : undefined}
      accessibilityLabel={props.accessibilityLabel}
      class={`${INPUT_CLASS} h-8 ${props.class ?? ''}`}
      style={{ fontSize: 12 }}
    />
  )
}

/** 下拉选择：用官方的 `Menu` 承载列表（触发器自己画）。
 *
 *  为什么不自己渲染列表：自渲染列表只能排在文档流里，展开时会把下面的内容顶下去
 *  （「弹出不是浮在界面上」）；改成 `absolute` 又会被后续兄弟（列表行、表单字段）
 *  盖住——nsh 的 `zIndex` 只对同级生效，抬不到外层兄弟之上。
 *  官方 `Menu` 是**独立弹出的浮层**（桌面端弹出在自己的窗口里），不占文档流、
 *  不会被内容盖住、放不下时自己滚动，`Dialog` 里也能用（`Select` 的弹层在
 *  `Dialog` 里弹不出来，这才是当初「选择分类没有用」的根因）。
 *
 *  另外：组件函数体只执行一次（Solid 语义），`props` 的派生值必须放进
 *  `computed()` 或 JSX 表达式，否则选中后触发器文字不更新。 */
export function SelectField(props: {
  items: SelectItem[]
  value: string | null
  onChange: (value: string | null) => void
  placeholder?: string
  cleanable?: boolean
  disabled?: boolean
  class?: string
  /** 可选行首图标；返回 null 时只显示文字，不占位置。 */
  iconFor?: (value: string | null) => JSX.Element | null
}) {
  const title = computed(
    () => props.items.find((item) => item.value === props.value)?.title ?? props.placeholder ?? '',
  )
  const hasValue = computed(() => props.value !== null && props.value !== '')
  const trigger = (
    <Button
      class={
        `h-8 w-full flex-row items-center justify-between gap-2 rounded-md px-2.5 ${SOFT_FIELD_CLASS} ` +
        (props.disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer')
      }
      disabled={props.disabled}
      accessibilityLabel={title()}
    >
      <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
        {props.iconFor?.(props.value) ?? null}
        {hasValue() ? (
          <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
            {title()}
          </Text>
        ) : (
          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
            {title()}
          </Text>
        )}
      </View>
      <Icon name="chevron-down" size={12} color={token('muted-foreground')} />
    </Button>
  )

  if (props.disabled) return <View class={props.class ?? 'w-full'}>{trigger}</View>

  return (
    // 宽度类必须挂在外层 View 上：把 `class` 直接给 `Menu` 会让它的宿主塌成 0 宽，
    // 触发器整块不显示（实测）。
    <View class={props.class ?? 'w-full'}>
      <Menu
        placement="bottom"
        align="start"
        offset={4}
        popupClass="rounded-md border border-border bg-popover p-1 shadow-lg"
        trigger={trigger}
      >
        {props.items.map((item) => (
          <MenuItem
            class={
              'h-7 min-w-[120px] cursor-pointer flex-row items-center rounded px-2 transition ' +
              (item.value === props.value ? 'bg-accent' : 'hover:bg-accent')
            }
            accessibilityLabel={item.title}
            onSelect={() => {
              touchActivity()
              props.onChange(item.value)
            }}
          >
            {props.iconFor?.(item.value) ?? null}
            <Text
              class={
                item.value === props.value
                  ? 'text-xs font-medium text-accent-foreground'
                  : 'text-xs text-popover-foreground'
              }
            >
              {item.title}
            </Text>
          </MenuItem>
        ))}
      </Menu>
    </View>
  )
}

/** 统一开关样式：轨道与滑块都用主题色半透明版本，夜间模式自动适配。 */
export const SOFT_SWITCH_TRACK_CLASS =
  'h-5 w-9 flex-row items-center justify-start rounded-full border border-border/60 bg-muted/50 p-0.5 transition ' +
  'checked:border-primary/50 checked:bg-primary/45 disabled:opacity-45'
export const SOFT_SWITCH_THUMB_CLASS =
  'h-4 w-4 rounded-full bg-card/90 shadow-sm transition checked:translate-x-4 checked:bg-card/95'

/** 统一开关：保留 nsh Switch 的交互与无障碍语义，只替换视觉。 */
export function SoftSwitch(props: {
  checked: boolean
  onChange: (event: { checked: boolean }) => void
  label?: string
  disabled?: boolean
  testID?: string
}) {
  return (
    <Switch
      checked={props.checked}
      onChange={props.onChange}
      disabled={props.disabled}
      testID={props.testID}
      accessibilityLabel={props.label}
      trackClass={SOFT_SWITCH_TRACK_CLASS + (props.disabled ? '' : ' cursor-pointer')}
      thumbClass={SOFT_SWITCH_THUMB_CLASS}
    />
  )
}

export function SwitchField(props: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  hint?: string
  disabled?: boolean
  /** 开关紧贴文案左侧（默认开关在行尾右侧）。 */
  leading?: boolean
  /** 可选测试标识：同时挂在 Switch 与外层可点 View 上，供回归定位。 */
  testID?: string
}) {
  const control = (
    <SoftSwitch
      checked={props.checked}
      onChange={(event) => {
        touchActivity()
        props.onChange(event.checked)
      }}
      disabled={props.disabled}
      testID={props.testID}
      label={props.label}
    />
  )
  const press = props.disabled
    ? undefined
    : () => {
        touchActivity()
        props.onChange(!props.checked)
      }
  if (props.leading) {
    // 开关 + 标题一行；说明另起一行，左缘与开关对齐。
    return (
      <View
        class={`gap-1.5 py-1.5 ${props.disabled ? '' : 'cursor-pointer'}`}
        onPress={press}
        testID={props.testID ? `${props.testID}-row` : undefined}
      >
        <View class="flex-row items-center gap-2.5">
          {control}
          <Text class="text-xs text-foreground">{props.label}</Text>
        </View>
        {props.hint ? <Text class="text-[11px] text-muted-foreground">{props.hint}</Text> : null}
      </View>
    )
  }
  return (
    <View
      class={`flex-row items-center justify-between gap-2 py-1.5 ${props.disabled ? '' : 'cursor-pointer'}`}
      onPress={press}
      testID={props.testID ? `${props.testID}-row` : undefined}
    >
      <View class="flex-1 gap-0.5">
        <Text class="text-xs text-foreground">{props.label}</Text>
        {props.hint ? <Text class="text-[11px] text-muted-foreground">{props.hint}</Text> : null}
      </View>
      {control}
    </View>
  )
}

export function Chip(props: {
  label: string
  onPress?: () => void
  active?: boolean
  class?: string
}) {
  return (
    <View
      class={
        'flex-row items-center gap-1 rounded-full px-2 py-0.5 ' +
        (props.active ? 'bg-primary text-primary-foreground ' : 'bg-muted text-muted-foreground ') +
        (props.onPress ? 'cursor-pointer transition hover:bg-accent active:opacity-70 ' : '') +
        (props.class ?? '')
      }
      onPress={props.onPress}
      role={props.onPress ? 'button' : undefined}
    >
      <Text
        class={
          props.active
            ? 'text-[11px] font-medium text-primary-foreground'
            : 'text-[11px] font-medium text-muted-foreground'
        }
      >
        {props.label}
      </Text>
    </View>
  )
}

/** 统一分段切换容器：半透明底 + 细描边，与 SoftButton / 输入框共用一套主题色。 */
export function SoftTabs(props: { children: JSX.Element; class?: string }) {
  return (
    <Tabs
      class={`flex-row gap-1 rounded-lg border border-border/60 bg-card/40 p-1 ${props.class ?? ''}`}
    >
      {props.children}
    </Tabs>
  )
}

/** 统一分段切换项：选中态为半透明主色底 + 主色文字，hover 浅主色。 */
export function SoftTab(props: {
  label: string
  selected: boolean
  onPress?: () => void
  class?: string
  testID?: string
}) {
  return (
    <Tab
      selected={props.selected}
      testID={props.testID}
      onPress={
        props.onPress
          ? () => {
              touchActivity()
              props.onPress?.()
            }
          : undefined
      }
      class={
        `flex-1 items-center justify-center rounded-md px-2.5 py-1.5 text-xs transition hover:bg-primary/10 ` +
        (props.selected ? 'bg-primary/20 font-medium text-primary ' : 'text-foreground ') +
        (props.class ?? '')
      }
    >
      <Text class={props.selected ? 'text-xs font-medium text-primary' : 'text-xs text-foreground'}>
        {props.label}
      </Text>
    </Tab>
  )
}

export function EmptyState(props: {
  icon: IconName
  title: string
  hint?: string
  action?: JSX.Element
}) {
  return (
    <View class="flex-1 items-center justify-center gap-2 p-6">
      <View class="h-10 w-10 items-center justify-center rounded-full bg-muted">
        <Icon name={props.icon} size={18} color={token('muted-foreground')} />
      </View>
      <Text class="text-center text-sm font-medium text-foreground">{props.title}</Text>
      {props.hint ? (
        <Text class="max-w-sm text-center text-[11px] text-muted-foreground">{props.hint}</Text>
      ) : null}
      {props.action}
    </View>
  )
}

export function Divider() {
  return <View class="h-px w-full bg-border" />
}

export function Badge(props: {
  label: string
  tone?: 'neutral' | 'success' | 'warning' | 'danger'
}) {
  const tone = props.tone ?? 'neutral'
  const classes =
    tone === 'success'
      ? 'bg-success/10 text-success'
      : tone === 'warning'
        ? 'bg-warning/10 text-warning'
        : tone === 'danger'
          ? 'bg-destructive/10 text-destructive'
          : 'bg-muted text-muted-foreground'
  return (
    <View class={`rounded-full px-2 py-0.5 ${classes}`}>
      <Text class={`text-[11px] font-medium ${classes}`}>{props.label}</Text>
    </View>
  )
}

/** 设置页 / 预设页卡片：与导航、分类面板同款玻璃材质与圆角。 */
export function SettingsCard(props: { children: JSX.Element; class?: string }) {
  return (
    <LiquidGlass
      class={`gap-3 p-5 ${props.class ?? ''}`}
      radius={PANEL_METRICS.radius}
      specular={0.2}
      tintAlpha={0.36}
    >
      {props.children}
    </LiquidGlass>
  )
}

/** 卡片头：左侧品牌色图标块 + 标题/说明，右上角可放该卡片的操作。 */
export function CardHeader(props: {
  icon: IconName
  title: string
  hint?: string
  action?: JSX.Element
}) {
  return (
    <View class="flex-row items-start gap-2.5">
      <View class="h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
        <Icon name={props.icon} size={16} color={token('primary')} />
      </View>
      <View class="flex-1 gap-0.5 pt-0.5">
        <Text class="text-sm font-semibold text-foreground">{props.title}</Text>
        {props.hint ? <Text class="text-[11px] text-muted-foreground">{props.hint}</Text> : null}
      </View>
      {props.action ? <View class="shrink-0">{props.action}</View> : null}
    </View>
  )
}

/** 警示条：降低安全性的选项必须配完整、醒目的风险说明。 */
export function WarningBanner(props: { text: string }) {
  return (
    <View class="flex-row items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5">
      <Icon name="alert-triangle" size={14} color={token('warning')} class="mt-0.5 shrink-0" />
      <Text class="flex-1 text-[11px] text-warning">{props.text}</Text>
    </View>
  )
}

export function Spinner(props: { label?: string }) {
  return (
    <View class="flex-row items-center gap-2">
      <Text class="text-xs text-muted-foreground">{props.label ?? '…'}</Text>
    </View>
  )
}

/** 弹窗内容框：只负责尺寸与最大高度。
 *  拖动功能已移除（原 mouse 事件实现不稳定、易卡住）。
 *
 *  这里同时挂一份 `ToastHost`：桌面端 `Dialog` 是**独立原生窗口层**，主界面
 *  里的 Overlay 永远盖不住它的遮罩，所以提示条必须跟着弹窗一起抬上去
 *  （`Overlay` 会自动挂到最近的 Dialog 根视图）。弹窗打开时主界面那份由
 *  `modalOpen` 隐藏，避免同一句提示出现两次。 */
export function ModalFrame(props: { class?: string; maxHeight?: number; children: JSX.Element }) {
  // 弹窗统一走玻璃容器：调用方只给尺寸/圆角/描边，不再自己铺实底 bg-card。
  // ToastHost 必须留在玻璃里层，否则桌面独立窗口下提示条盖不到遮罩之上。
  return (
    <LiquidGlass
      radius={12}
      blur={10}
      refraction={18}
      specular={0.22}
      tintAlpha={0.9}
      alphaMin={0.96}
      alphaMax={0.99}
      fallbackClass="bg-card/95"
      class={props.class}
      style={{ maxHeight: props.maxHeight }}
    >
      <>
        {props.children}
        <ToastHost />
      </>
    </LiquidGlass>
  )
}

/** 页面进入时的淡入：切换解锁页 / 主界面时不再硬切。
 *
 *  首帧必须停在起点、下一帧再切到终点，声明式的 `transition` 才会补间；
 *  组件函数体只执行一次（Solid 语义），所以起点由 signal 决定、在挂载后的
 *  第一帧里翻过来。 */
export function FadeIn(props: { children: JSX.Element; duration?: number }) {
  const shown = signal(false)
  const duration = props.duration ?? 200

  effect(() => {
    const frame = requestAnimationFrame(() => shown.set(true))
    cleanup(() => cancelAnimationFrame(frame))
  })

  return (
    <View
      class="flex-1"
      style={{
        opacity: shown() ? 1 : 0,
        transitionProperty: 'opacity',
        transitionDuration: duration,
        transitionTimingFunction: 'ease-out',
      }}
    >
      {props.children}
    </View>
  )
}
