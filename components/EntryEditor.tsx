import { cleanup, effect, Scroll, signal, Text, View, windowSize } from 'nsh'
import { Dialog, Switch, Tab, Tabs, TextView } from 'nsh/base'
import { t } from 'nsh/i18n'

import { errorText } from '../lib/errors'
import {
  categories,
  confirm,
  entryEditor,
  findPresetByValue,
  presets,
  saveEntry,
  savePreset,
  touchActivity,
} from '../lib/state'
import type { EntryEditorState, EntryInput } from '../lib/types'
import * as native from '../lib/native'
import { GeneratorDialog } from './GeneratorDialog'
import { PresetPicker } from './PresetPicker'
import {
  ActionButton,
  Field,
  IconButton,
  SelectField,
  Spinner,
  PasswordField,
  TextField,
  MODAL_BACKDROP_CLASS,
  MODAL_CLASS,
  ModalFrame,
} from './ui'
import { CategoryIcon } from './CategoryIcon'

function emptyForm(categoryId: string | null): EntryInput {
  return {
    categoryId,
    title: '',
    url: null,
    username: '',
    password: '',
    email: '',
    phone: '',
    notes: '',
    favorite: false,
  }
}

function formKey(form: EntryInput): string {
  return JSON.stringify(form)
}

type PresetField = 'username' | 'password' | 'email' | 'phone'

/** 「存为预设」按钮只对输入停止 300ms 后的快照判断可用性，
 *  避免每敲一个字就闪一下按钮。 */
function presetValues(form: EntryInput): Record<PresetField, string> {
  return {
    username: form.username,
    password: form.password,
    email: form.email,
    phone: form.phone,
  }
}

/** 输入停止 300ms 后才把当前值交给按钮状态判断；同类同值已有预设则禁用置灰。 */
const PRESET_DEBOUNCE_MS = 300

function applyPreset(
  type: string,
  value: string | null,
  form: { update: (fn: (current: EntryInput) => EntryInput) => void },
) {
  if (!value) return
  const preset = presets().find((item) => item.id === value)
  if (!preset) return
  form.update((current) => {
    if (type === 'username') return { ...current, username: preset.value }
    if (type === 'email') return { ...current, email: preset.value }
    if (type === 'phone') return { ...current, phone: preset.value }
    if (type === 'password') return { ...current, password: preset.value }
    return current
  })
}

export function EntryEditor(props: { state: EntryEditorState }) {
  const form = signal<EntryInput>(emptyForm(props.state.categoryId))
  const original = signal('')
  const loading = signal(props.state.id !== null)
  const busy = signal(false)
  const error = signal('')
  const tab = signal<'edit' | 'preview'>('edit')
  const generatorOpen = signal(false)
  const presetProbe = signal(presetValues(emptyForm(props.state.categoryId)))
  let presetTimer: ReturnType<typeof setTimeout> | null = null

  cleanup(() => {
    if (presetTimer !== null) clearTimeout(presetTimer)
  })

  effect(() => {
    const snapshot = presetValues(form())
    if (presetTimer !== null) clearTimeout(presetTimer)
    presetTimer = setTimeout(() => {
      presetTimer = null
      presetProbe.set(snapshot)
    }, PRESET_DEBOUNCE_MS)
  })

  effect(() => {
    const id = props.state.id
    if (!id) {
      const initial = emptyForm(props.state.categoryId)
      form.set(initial)
      original.set(formKey(initial))
      loading.set(false)
      return
    }
    loading.set(true)
    try {
      const entry = native.getEntry(id)
      const next: EntryInput = {
        categoryId: entry.categoryId ?? null,
        title: entry.title,
        url: entry.url ?? null,
        username: entry.username,
        password: entry.password,
        email: entry.email,
        phone: entry.phone,
        notes: entry.notes,
        favorite: entry.favorite,
      }
      form.set(next)
      original.set(formKey(next))
    } catch (cause) {
      error.set(errorText(cause))
    } finally {
      loading.set(false)
    }
  })

  const dirty = () => formKey(form()) !== original()

  /** 把当前字段值直接存成该类型的预设值，省去再开预设页手动录入。 */
  async function saveAsPreset(type: string, raw: string) {
    const value = raw.trim()
    if (!value || findPresetByValue(type, value)) return
    await savePreset({ fieldType: type, label: '', value }, null)
  }

  /** 字段标签右上角的「存为预设」：始终占位避免布局跳动；值非空且同类未存过时
   *  显示为主色文字可点，否则灰色禁用。判断基于 300ms 防抖后的快照。 */
  function presetSaveAction(type: PresetField, testID: string) {
    const value = presetProbe()[type].trim()
    const canSave = value.length > 0 && !findPresetByValue(type, value)
    return (
      <ActionButton
        variant={canSave ? 'primary-ghost' : 'ghost'}
        label={t('preset.saveCurrent')}
        class="h-4 px-1"
        testID={testID}
        disabled={!canSave}
        onPress={() => void saveAsPreset(type, value)}
      />
    )
  }

  function requestClose() {
    if (busy()) return
    if (dirty()) {
      confirm.set({
        title: t('entry.discard'),
        message: t('entry.discardHint'),
        confirmLabel: t('entry.discard'),
        destructive: true,
        onConfirm: () => entryEditor.set(null),
      })
      return
    }
    entryEditor.set(null)
  }

  async function save() {
    if (busy()) return
    error.set('')
    const current = form()
    if (!current.title.trim()) {
      error.set(t('entry.titleRequired'))
      return
    }
    busy.set(true)
    try {
      const input: EntryInput = {
        ...current,
        title: current.title.trim(),
        url: current.url?.trim() ? current.url.trim() : null,
      }
      await saveEntry(input, props.state.id)
      entryEditor.set(null)
    } catch (cause) {
      error.set(errorText(cause))
    } finally {
      busy.set(false)
    }
  }

  const categoryItems = [
    { value: '', title: t('entry.uncategorized') },
    ...categories().map((category) => ({
      value: category.id,
      title: category.name,
    })),
  ]
  // 下拉里只把图标当图形显示，不再把图标名拼进文字；找不到图标就只显示分类名。
  const categoryIcon = (value: string | null) => {
    if (!value) return null
    const category = categories().find((item) => item.id === value)
    return category ? <CategoryIcon icon={category.icon} size={16} /> : null
  }

  const body = (
    <View class="gap-3">
      <View class="flex-row items-start gap-3">
        <View class="flex-1 gap-1">
          <Text class="text-sm font-semibold text-foreground">
            {props.state.id ? t('entry.dialogEdit') : t('entry.dialogCreate')}
          </Text>
          <Text class="text-xs text-muted-foreground">{t('entry.formHint')}</Text>
        </View>
        <IconButton icon="close" label={t('common.close')} onPress={requestClose} />
      </View>

      <If when={loading()}>
        <View class="items-center justify-center py-10">
          <Spinner label={t('common.loading')} />
        </View>
      </If>

      <If when={!loading()}>
        <View class="gap-3">
          <Field label={t('entry.title')}>
            <TextField
              value={form().title}
              onChange={(value) => form.update((current) => ({ ...current, title: value }))}
              placeholder={t('entry.titlePlaceholder')}
              maxLength={120}
              autoFocus
              accessibilityLabel={t('entry.title')}
            />
          </Field>

          <Field label={t('entry.url')}>
            <TextField
              value={form().url ?? ''}
              onChange={(value) =>
                form.update((current) => ({
                  ...current,
                  url: value.trim() ? value : null,
                }))
              }
              placeholder="https://"
              autoComplete="url"
              accessibilityLabel={t('entry.url')}
            />
          </Field>

          {/* 星标与分类同一行、各占一半宽度；两个 Field 让标签行与输入行分别对齐。 */}
          <View class="flex-row gap-3">
            <View class="min-w-0 flex-1">
              <Field label={t('entry.category')}>
                <SelectField
                  items={categoryItems}
                  value={form().categoryId ?? null}
                  iconFor={categoryIcon}
                  onChange={(value) =>
                    form.update((current) => ({
                      ...current,
                      categoryId: value ? value : null,
                    }))
                  }
                  placeholder={t('entry.uncategorized')}
                />
              </Field>
            </View>
            <View class="min-w-0 flex-1">
              <Field label={t('entry.star')}>
                <View
                  class="h-8 flex-row items-center gap-2 cursor-pointer"
                  onPress={() => {
                    touchActivity()
                    form.update((current) => ({ ...current, favorite: !current.favorite }))
                  }}
                >
                  <Switch
                    checked={form().favorite}
                    onChange={(event) => {
                      touchActivity()
                      form.update((current) => ({ ...current, favorite: event.checked }))
                    }}
                    trackClass="h-5 w-9 flex-row items-center justify-start rounded-full bg-muted p-0.5 transition checked:bg-primary cursor-pointer"
                    thumbClass="h-4 w-4 rounded-full bg-background checked:translate-x-4"
                    accessibilityLabel={t('entry.star')}
                  />
                  <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {t('entry.starredHint')}
                  </Text>
                </View>
              </Field>
            </View>
          </View>

          <View class="flex-row gap-3">
            <View class="flex-1">
              <Field
                label={t('entry.username')}
                action={presetSaveAction('username', 'preset-add-username')}
              >
                <TextField
                  value={form().username}
                  onChange={(value) => form.update((current) => ({ ...current, username: value }))}
                  autoComplete="username"
                  accessibilityLabel={t('entry.username')}
                />
              </Field>
            </View>
            <View class="w-44 shrink-0 self-end">
              <PresetPicker type="username" onPick={(id) => applyPreset('username', id, form)} />
            </View>
          </View>

          <View class="flex-row gap-3">
            <View class="flex-1">
              <Field
                label={t('entry.password')}
                action={presetSaveAction('password', 'preset-add-password')}
              >
                <View class="flex-row items-center gap-1.5">
                  <PasswordField
                    value={form().password}
                    onChange={(value) =>
                      form.update((current) => ({ ...current, password: value }))
                    }
                    placeholder={t('entry.password')}
                    autoComplete="new-password"
                    accessibilityLabel={t('entry.password')}
                    class="flex-1"
                  />
                  <IconButton
                    icon="sparkles"
                    label={t('generator.open')}
                    onPress={() => generatorOpen.set(true)}
                  />
                </View>
              </Field>
            </View>
            <View class="w-44 shrink-0 self-end">
              <PresetPicker type="password" onPick={(id) => applyPreset('password', id, form)} />
            </View>
          </View>

          <View class="flex-row gap-3">
            <View class="flex-1">
              <Field
                label={t('entry.email')}
                action={presetSaveAction('email', 'preset-add-email')}
              >
                <TextField
                  value={form().email}
                  onChange={(value) => form.update((current) => ({ ...current, email: value }))}
                  autoComplete="email"
                  accessibilityLabel={t('entry.email')}
                />
              </Field>
            </View>
            <View class="w-44 shrink-0 self-end">
              <PresetPicker type="email" onPick={(id) => applyPreset('email', id, form)} />
            </View>
          </View>

          <View class="flex-row gap-3">
            <View class="flex-1">
              <Field
                label={t('entry.phone')}
                action={presetSaveAction('phone', 'preset-add-phone')}
              >
                <TextField
                  value={form().phone}
                  onChange={(value) => form.update((current) => ({ ...current, phone: value }))}
                  autoComplete="tel"
                  accessibilityLabel={t('entry.phone')}
                />
              </Field>
            </View>
            <View class="w-44 shrink-0 self-end">
              <PresetPicker type="phone" onPick={(id) => applyPreset('phone', id, form)} />
            </View>
          </View>

          <View class="gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-medium text-muted-foreground">{t('entry.notes')}</Text>
              <Tabs class="flex-row gap-1 rounded-md bg-muted p-0.5">
                <Tab
                  selected={tab() === 'edit'}
                  onPress={() => tab.set('edit')}
                  class="rounded px-2.5 py-1 selected:bg-card"
                >
                  <Text class="text-xs text-foreground">{t('entry.notesEdit')}</Text>
                </Tab>
                <Tab
                  selected={tab() === 'preview'}
                  onPress={() => tab.set('preview')}
                  class="rounded px-2.5 py-1 selected:bg-card"
                >
                  <Text class="text-xs text-foreground">{t('entry.notesPreview')}</Text>
                </Tab>
              </Tabs>
            </View>
            <If when={tab() === 'edit'}>
              {/* 固定高度 + 裁剪的容器：把滚动尺寸测量挡在这一层，避免多行 Input
                  在聚焦/切换 Tab 后把自身内容高度报给外层 Scroll 而撑大弹窗；
                  文本滚动仍由 nsh 多行 Input 自己负责（单一滚动所有者）。 */}
              <View class="overflow-hidden" style={{ height: 180 }}>
                <TextField
                  value={form().notes}
                  onChange={(value) => form.update((current) => ({ ...current, notes: value }))}
                  multiline
                  placeholder={t('entry.notesPlaceholder')}
                  accessibilityLabel={t('entry.notes')}
                  class="h-full"
                  style={{
                    paddingTop: 10,
                    paddingBottom: 10,
                    paddingLeft: 12,
                    paddingRight: 12,
                  }}
                />
              </View>
            </If>
            <If when={tab() === 'preview'}>
              <View
                class="rounded-md border border-input bg-background p-3"
                style={{ height: 180 }}
              >
                <Scroll class="flex-1">
                  <If when={form().notes.trim().length > 0}>
                    <TextView markdown={form().notes} selectable class="text-xs text-foreground" />
                  </If>
                  <If when={form().notes.trim().length === 0}>
                    <Text class="text-xs text-muted-foreground">{t('entry.noNotes')}</Text>
                  </If>
                </Scroll>
              </View>
            </If>
          </View>

          <If when={error()}>
            <View class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2">
              <Text class="text-xs text-destructive">{error()}</Text>
            </View>
          </If>

          <View class="flex-row justify-end gap-2 pt-1">
            <ActionButton label={t('common.cancel')} variant="ghost" onPress={requestClose} />
            <ActionButton
              label={t('common.save')}
              variant="primary"
              icon="check"
              disabled={busy()}
              onPress={() => void save()}
            />
          </View>
        </View>
      </If>
    </View>
  )

  return (
    <>
      <Dialog
        open={true}
        closeOnBackdropPress={false}
        closeOnEscape={false}
        animation="fade"
        accessibilityLabel={props.state.id ? t('entry.dialogEdit') : t('entry.dialogCreate')}
        class={MODAL_CLASS}
        backdropClass={MODAL_BACKDROP_CLASS}
        style={{ width: 760, maxWidth: '94%' }}
      >
        <ModalFrame
          class="overflow-hidden rounded-xl border border-border bg-card shadow-xl"
          maxHeight={Math.max(360, windowSize().height - 72)}
        >
          <Scroll style={{ maxHeight: Math.max(360, windowSize().height - 72) }} contentClass="p-4">
            {body}
          </Scroll>
        </ModalFrame>
      </Dialog>
      <GeneratorDialog
        open={generatorOpen()}
        onClose={() => generatorOpen.set(false)}
        onUse={(password) => form.update((current) => ({ ...current, password }))}
      />
    </>
  )
}
