import { computed, effect, Image, Scroll, signal, Text, token, View, windowSize } from 'nsh'
import { Dialog, Switch, Tooltip } from 'nsh/base'
import { t } from 'nsh/i18n'

import { errorText } from '../lib/errors'
import { iconPackStatus, refreshIconPackStatuses } from '../lib/icon-packs'
import {
  categories,
  categoryEditor,
  confirm,
  openSettingsSection,
  removeCategory,
  saveCategory,
} from '../lib/state'
import { CATEGORY_COLORS } from '../lib/category-icons'
import { soft3dIconName } from '../lib/category-icon-key'
import { ensureSoft3dIcons, soft3dIconId, soft3dIcons } from '../lib/soft3d-icons'
import type { CategoryInput } from '../lib/types'
import { CategoryIcon } from './CategoryIcon'
import { Icon } from './Icon'
import {
  ActionButton,
  ColorPickerControl,
  Field,
  IconButton,
  TextField,
  MODAL_BACKDROP_CLASS,
  MODAL_CLASS,
  ModalFrame,
} from './ui'

/** `#RRGGBB` 或 `#RRGGBBAA`；alpha 为 FF 时收敛成 6 位，其它情况保留透明度。 */
function validHex(value: string): string | null {
  const trimmed = value.trim().toUpperCase()
  if (!trimmed) return null
  const body = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
  if (body.length === 6 && /^[0-9A-F]{6}$/.test(body)) return `#${body}`
  if (body.length === 8 && /^[0-9A-F]{8}$/.test(body)) {
    return body.endsWith('FF') ? `#${body.slice(0, 6)}` : `#${body}`
  }
  return null
}

/** 1000 枚图标一次画完会卡住弹窗，按页渲染；每页 40 枚，窄屏自动换行。 */
const ICON_PAGE_SIZE = 40

export function CategoryEditor(props: { state: { id: string | null } }) {
  const name = signal('')
  const color = signal<string | null>(null)
  const icon = signal<string | null>(null)
  const error = signal('')
  const busy = signal(false)
  const iconQuery = signal('')
  const iconPage = signal(0)
  const editing = () => props.state.id !== null
  const modalMaxHeight = Math.max(320, windowSize().height - 80)
  const currentIconName = computed(() => {
    const value = icon()
    if (!value) return t('category.noIcon')
    return soft3dIconName(value) ?? value
  })

  // 弹窗打开时才去读 JSON 资源；在此之前图标列表是空的，加载完自动刷新。
  // 同时刷新本地完整包状态：已下载过就隐藏「下载更多图标」入口。
  void ensureSoft3dIcons()
  void refreshIconPackStatuses()

  const filteredIcons = computed(() => {
    const query = iconQuery().trim().toLowerCase()
    const list = soft3dIcons()
    return query ? list.filter((item) => item.name.includes(query)) : list
  })
  const pageCount = computed(() => Math.max(1, Math.ceil(filteredIcons().length / ICON_PAGE_SIZE)))
  const pageIcons = computed(() =>
    filteredIcons().slice(iconPage() * ICON_PAGE_SIZE, (iconPage() + 1) * ICON_PAGE_SIZE),
  )

  function searchIcons(value: string) {
    iconQuery.set(value)
    iconPage.set(0)
  }

  function openIconPackSettings() {
    categoryEditor.set(null)
    openSettingsSection('icons')
  }

  effect(() => {
    error.set('')
    if (!props.state.id) {
      name.set('')
      color.set(null)
      icon.set(null)
      return
    }
    const category = categories().find((item) => item.id === props.state.id)
    if (!category) return
    name.set(category.name)
    color.set(category.color ?? null)
    icon.set(category.icon ?? null)
  })

  async function submit() {
    if (busy()) return
    const trimmed = name().trim()
    if (!trimmed) {
      error.set(t('sidebar.nameRequired'))
      return
    }
    const chosenColor = color()
    if (chosenColor && !validHex(chosenColor)) {
      error.set(t('category.colorInvalid'))
      return
    }
    busy.set(true)
    try {
      const input: CategoryInput = {
        name: trimmed,
        color: chosenColor ? validHex(chosenColor) : null,
        icon: icon(),
      }
      const result = await saveCategory(input, props.state.id)
      if (result) categoryEditor.set(null)
    } catch (cause) {
      error.set(errorText(cause))
    } finally {
      busy.set(false)
    }
  }

  return (
    <Dialog
      open={true}
      closeOnBackdropPress={false}
      closeOnEscape={false}
      animation="fade"
      accessibilityLabel={editing() ? t('category.editTitle') : t('category.newTitle')}
      class={MODAL_CLASS}
      backdropClass={MODAL_BACKDROP_CLASS}
      style={{ width: 540, maxWidth: '94%' }}
    >
      <ModalFrame
        class="overflow-hidden rounded-xl border border-border bg-card shadow-xl"
        maxHeight={modalMaxHeight}
      >
        <Scroll
          style={{ maxHeight: modalMaxHeight }}
          contentClass="gap-3 px-4 pb-3 pt-4"
          testID="category-editor-scroll"
        >
          <View class="flex-row items-start gap-3">
            <View class="flex-1 gap-0.5">
              <Text class="text-sm font-semibold text-foreground">
                {editing() ? t('category.editTitle') : t('category.newTitle')}
              </Text>
              <Text class="text-xs text-muted-foreground">{t('category.hint')}</Text>
            </View>
            <IconButton
              icon="close"
              label={t('common.close')}
              onPress={() => categoryEditor.set(null)}
            />
          </View>

          <View class="gap-3">
            <Field label={t('sidebar.nameLabel')}>
              <View class="gap-1">
                <TextField
                  value={name()}
                  onChange={(value) => {
                    name.set(value)
                    if (error()) error.set('')
                  }}
                  placeholder={t('sidebar.namePlaceholder')}
                  maxLength={40}
                  autoFocus
                  accessibilityLabel={t('sidebar.nameLabel')}
                />
                <If when={error()}>
                  <Text class="text-[11px] text-destructive" testID="category-error">
                    {error()}
                  </Text>
                </If>
              </View>
            </Field>

            <Field
              label={t('category.iconBackground')}
              hint={t('category.colorHint')}
              action={
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[11px] text-muted-foreground">{t('category.noColor')}</Text>
                  <Switch
                    checked={color() === null}
                    onChange={(event) => color.set(event.checked ? null : CATEGORY_COLORS[0])}
                    accessibilityLabel={t('category.noColor')}
                    testID="category-no-color"
                    trackClass="h-5 w-9 cursor-pointer flex-row items-center justify-start rounded-full bg-muted p-0.5 transition checked:bg-primary"
                    thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-4"
                  />
                </View>
              }
            >
              <View class="gap-2">
                {/* Banner overlay：底色完全由所选颜色（含透明度）决定，里面是图标 + 标题。 */}
                <View
                  class="items-start overflow-hidden rounded-lg border border-border p-2.5"
                  style={{ backgroundColor: color() ?? token('muted') }}
                  testID="category-banner"
                >
                  <View class="flex-row items-center gap-3">
                    <CategoryIcon icon={icon() ?? soft3dIconId('home')} size={60} />
                    <Text class="font-semibold text-foreground" style={{ fontSize: 24 }}>
                      {name().trim() || t('category.untitled')}
                    </Text>
                  </View>
                </View>
                {/* 颜色选择器；「不设颜色」由标题行右侧的开关表达。 */}
                <ColorPickerControl
                  value={color() ?? CATEGORY_COLORS[0]}
                  onChange={(value) => {
                    color.set(value)
                    if (error()) error.set('')
                  }}
                />
              </View>
            </Field>

            <Field
              label={t('category.icon')}
              action={
                <Text class="text-[11px] text-foreground" testID="category-current-icon">
                  {t('category.currentIcon', { name: currentIconName() })}
                </Text>
              }
            >
              <View class="gap-2">
                <TextField
                  value={iconQuery()}
                  onChange={searchIcons}
                  placeholder={t('category.iconSearchPlaceholder')}
                  accessibilityLabel={t('category.iconSearch')}
                  testID="category-icon-search"
                />
                {/* 图标格子限高：小窗口里只滚这一块，不把保存按钮顶出弹窗。 */}
                <Scroll class="max-h-[208px]" contentClass="flex-row flex-wrap gap-1.5">
                  <View
                    class={
                      'h-10 w-10 items-center justify-center rounded-md border ' +
                      (icon() === null
                        ? 'border-ring bg-accent'
                        : 'border-border bg-background hover:bg-accent')
                    }
                    onPress={() => icon.set(null)}
                    role="button"
                    accessibilityLabel={t('category.noIcon')}
                    testID="category-icon-none"
                    tooltip={
                      <Tooltip
                        placement="top"
                        delay={350}
                        class="rounded-md border border-border bg-popover px-2 py-1 shadow-md"
                      >
                        <Text class="text-[11px] text-popover-foreground">
                          {t('category.noIcon')}
                        </Text>
                      </Tooltip>
                    }
                  >
                    <Icon name="close" size={18} color={token('muted-foreground')} />
                  </View>
                  <Each of={pageIcons()} key={(item) => item.name}>
                    {(item) => (
                      <View
                        class={
                          'h-10 w-10 cursor-pointer items-center justify-center rounded-md border ' +
                          (icon() === soft3dIconId(item().name)
                            ? 'border-ring bg-accent'
                            : 'border-border bg-background hover:bg-accent')
                        }
                        onPress={() => icon.set(soft3dIconId(item().name))}
                        role="button"
                        accessibilityLabel={item().name}
                        testID={`category-icon-${item().name}`}
                        tooltip={
                          <Tooltip
                            placement="top"
                            delay={350}
                            class="rounded-md border border-border bg-popover px-2 py-1 shadow-md"
                          >
                            <Text class="text-[11px] text-popover-foreground">{item().name}</Text>
                          </Tooltip>
                        }
                      >
                        <Image
                          src={item().url}
                          style={{ width: 36, height: 36 }}
                          accessibilityLabel={item().name}
                        />
                      </View>
                    )}
                  </Each>
                </Scroll>
                <If when={filteredIcons().length === 0}>
                  <Text class="py-2 text-center text-[11px] text-muted-foreground">
                    {t('category.iconNoResults')}
                  </Text>
                </If>
                <View class="flex-row items-center justify-between gap-2">
                  <IconButton
                    icon="chevron-left"
                    label={t('category.iconPrevious')}
                    disabled={iconPage() === 0}
                    onPress={() => iconPage.set(Math.max(0, iconPage() - 1))}
                    testID="category-icon-prev"
                  />
                  <Text class="text-[11px] text-muted-foreground" testID="category-icon-page">
                    {t('category.iconPage', {
                      page: iconPage() + 1,
                      total: pageCount(),
                      count: filteredIcons().length,
                    })}
                  </Text>
                  <IconButton
                    icon="chevron-right"
                    label={t('category.iconNext')}
                    disabled={iconPage() >= pageCount() - 1}
                    onPress={() => iconPage.set(Math.min(pageCount() - 1, iconPage() + 1))}
                    testID="category-icon-next"
                  />
                </View>
                <If when={!iconPackStatus('category-icons-soft3d').installed}>
                  <View class="flex-row justify-center pt-0.5">
                    <ActionButton
                      label={t('iconPack.downloadMore')}
                      icon="download"
                      variant="primary-ghost"
                      onPress={openIconPackSettings}
                      testID="category-more-icons"
                    />
                  </View>
                </If>
              </View>
            </Field>

            <View class="flex-row items-center justify-between gap-2 pt-1">
              <If when={editing()}>
                <ActionButton
                  label={t('sidebar.delete')}
                  icon="trash"
                  variant="danger"
                  onPress={() =>
                    confirm.set({
                      title: t('sidebar.delete'),
                      message: t('sidebar.deleteConfirm'),
                      confirmLabel: t('common.delete'),
                      destructive: true,
                      onConfirm: () => {
                        categoryEditor.set(null)
                        void removeCategory(props.state.id as string)
                      },
                    })
                  }
                />
              </If>
              <View class="flex-1" />
              <ActionButton
                label={t('common.cancel')}
                variant="ghost"
                onPress={() => categoryEditor.set(null)}
              />
              <ActionButton
                label={t('common.save')}
                variant="primary"
                icon="check"
                disabled={busy()}
                onPress={() => void submit()}
              />
            </View>
          </View>
        </Scroll>
      </ModalFrame>
    </Dialog>
  )
}
