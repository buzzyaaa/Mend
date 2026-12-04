import { Scroll, signal, Text, View } from 'nsh'
import { Tab, Tabs } from 'nsh/base'
import { t } from 'nsh/i18n'

import {
  activePage,
  confirm,
  findPresetByValue,
  movePreset,
  presets,
  removePreset,
  savePreset,
} from '../lib/state'
import { PANEL_METRICS } from '../lib/panel-metrics'
import type { Preset, PresetInput } from '../lib/types'
import { ActionButton, CardHeader, EmptyState, IconButton, SettingsCard, TextField } from './ui'

const TYPES = ['username', 'email', 'phone', 'password'] as const
type PresetType = (typeof TYPES)[number]

function typeLabel(type: string): string {
  return t(`preset.types.${type}`)
}

/** 值在前面且必填，说明在后面且选填；点击任一字段就地编辑，失焦/回车/保存按钮提交。
 *  只提交被改的字段，说明可以清空。 */
function PresetRow(props: {
  preset: Preset
  index: number
  total: number
  onInvalid: () => void
  onDuplicate: () => void
}) {
  const editing = signal<'value' | 'label' | null>(null)
  const draft = signal('')
  const busy = signal(false)

  function begin(field: 'value' | 'label') {
    if (busy()) return
    draft.set(field === 'value' ? props.preset.value : props.preset.label)
    editing.set(field)
  }

  async function commit() {
    const field = editing()
    if (!field || busy()) return
    const next = draft().trim()
    const current = props.preset
    const original = field === 'value' ? current.value : current.label
    editing.set(null)
    if (field === 'value' && !next) {
      props.onInvalid()
      return
    }
    // 同类同值即为重复，说明文字不参与比较。
    if (field === 'value' && findPresetByValue(current.fieldType, next, current.id)) {
      props.onDuplicate()
      return
    }
    if (next === original) return

    const input: PresetInput = {
      fieldType: current.fieldType,
      label: field === 'label' ? next : current.label,
      value: field === 'value' ? next : current.value,
    }
    busy.set(true)
    try {
      await savePreset(input, current.id)
    } finally {
      busy.set(false)
    }
  }

  function fieldView(field: 'value' | 'label') {
    return (
      <If
        when={editing() === field}
        else={
          <View
            class="flex h-7 min-w-0 flex-1 items-center rounded px-1.5 hover:bg-accent/60 active:opacity-70"
            onPress={() => begin(field)}
          >
            <Text
              class={
                field === 'value'
                  ? 'text-xs font-medium text-foreground'
                  : 'text-xs text-muted-foreground'
              }
              style={{ numberOfLines: 1 }}
            >
              {field === 'value' ? props.preset.value : props.preset.label.trim() || '—'}
            </Text>
          </View>
        }
      >
        <TextField
          value={draft()}
          onChange={draft.set}
          onBlur={() => void commit()}
          onSubmit={() => void commit()}
          autoFocus
          maxLength={field === 'value' ? 512 : 40}
          accessibilityLabel={field === 'value' ? t('preset.value') : t('preset.label')}
          class="h-7 border-primary bg-background px-1.5"
        />
      </If>
    )
  }

  return (
    <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2 py-1.5">
      <View class="flex min-w-0 flex-row items-center" style={{ flex: 3 }}>
        {fieldView('value')}
      </View>
      <View class="flex min-w-0 flex-row items-center" style={{ flex: 2 }}>
        {fieldView('label')}
      </View>
      <IconButton
        icon="check"
        label={t('common.save')}
        size={14}
        class="h-7 w-7"
        disabled={!editing() || busy()}
        onPress={() => void commit()}
      />
      <IconButton
        icon="arrow-up"
        label={t('entry.moveUp')}
        size={14}
        class="h-7 w-7"
        disabled={props.index === 0 || busy()}
        onPress={() => void movePreset(props.preset, -1)}
      />
      <IconButton
        icon="arrow-down"
        label={t('entry.moveDown')}
        size={14}
        class="h-7 w-7"
        disabled={props.index === props.total - 1 || busy()}
        onPress={() => void movePreset(props.preset, 1)}
      />
      <IconButton
        icon="trash"
        label={t('common.delete')}
        size={14}
        class="h-7 w-7"
        onPress={() =>
          confirm.set({
            title: t('preset.edit'),
            message: t('preset.deleteConfirm'),
            confirmLabel: t('common.delete'),
            destructive: true,
            onConfirm: () => void removePreset(props.preset.id),
          })
        }
      />
    </View>
  )
}

/** 预设值独立页面：左侧导航栏「密码列表」下方入口打开。
 *  四类预设仍是本地加密存储，解锁后才可见；编辑条目时可一键取用或就地新增。 */
export function PresetsPage() {
  const activeType = signal<PresetType>('username')
  const label = signal('')
  const value = signal('')
  const error = signal('')
  const busy = signal(false)

  const forType = (type: string) => presets().filter((preset) => preset.fieldType === type)

  function resetForm() {
    label.set('')
    value.set('')
    error.set('')
  }

  async function submit() {
    if (busy()) return
    const trimmedValue = value().trim()
    const trimmedLabel = label().trim()
    if (!trimmedValue) {
      error.set(t('preset.invalid'))
      return
    }
    if (findPresetByValue(activeType(), trimmedValue)) {
      error.set(t('preset.duplicate'))
      return
    }
    busy.set(true)
    try {
      const input: PresetInput = {
        fieldType: activeType(),
        label: trimmedLabel,
        value: trimmedValue,
      }
      const result = await savePreset(input, null)
      if (result) resetForm()
    } finally {
      busy.set(false)
    }
  }

  return (
    <View class="h-full min-h-0 flex-col">
      <View class="min-h-0 flex-1">
        <Scroll
          class="flex-1"
          contentClass="mx-auto w-full px-6 pb-16 pt-6 max-w-[980px]"
          contentStyle={{ gap: PANEL_METRICS.inset }}
        >
          {/* 页头并入首张卡片：标题/说明 + 右上角返回密码列表，表单收成同一行。 */}
          <SettingsCard>
            <CardHeader
              icon="plus"
              title={t('preset.title')}
              hint={t('preset.hint')}
              action={
                <ActionButton
                  icon="list"
                  label={t('entry.listTitle')}
                  variant="ghost"
                  class="h-7 px-2"
                  testID="presets-back"
                  onPress={() => activePage.set('entries')}
                />
              }
            />
            <View class="gap-1.5">
              <View class="flex-row items-center gap-2">
                <View class="flex min-w-0 flex-1 flex-row items-center">
                  <TextField
                    value={value()}
                    onChange={value.set}
                    placeholder={t('preset.valuePlaceholder')}
                    maxLength={512}
                    accessibilityLabel={t('preset.value')}
                    onSubmit={() => void submit()}
                  />
                </View>
                <View class="flex min-w-0 flex-1 flex-row items-center">
                  <TextField
                    value={label()}
                    onChange={label.set}
                    placeholder={t('preset.labelPlaceholder')}
                    maxLength={40}
                    accessibilityLabel={t('preset.label')}
                    onSubmit={() => void submit()}
                  />
                </View>
                <ActionButton
                  label={t('preset.addFor', { type: typeLabel(activeType()) })}
                  variant="primary"
                  icon="plus"
                  class="shrink-0"
                  disabled={busy()}
                  onPress={() => void submit()}
                />
              </View>
              <If when={error()}>
                <Text class="text-xs text-destructive">{error()}</Text>
              </If>
            </View>
          </SettingsCard>

          {/* 预设列表：同样放进白色卡片，四类切换 + 行内编辑。 */}
          <SettingsCard>
            <CardHeader icon="clipboard-list" title={t('preset.listTitle')} />
            <Tabs class="flex-row gap-1 rounded-lg bg-muted p-1">
              <Each of={TYPES} key={(type) => type}>
                {(type) => (
                  <Tab
                    selected={activeType() === type()}
                    onPress={() => {
                      activeType.set(type())
                      resetForm()
                    }}
                    class="flex-1 items-center rounded-md px-2.5 py-1.5 selected:bg-card"
                  >
                    <Text class="text-xs text-foreground">
                      {`${typeLabel(type())} (${forType(type()).length})`}
                    </Text>
                  </Tab>
                )}
              </Each>
            </Tabs>

            <View class="gap-1.5">
              <If when={forType(activeType()).length === 0}>
                <EmptyState icon="clipboard-list" title={t('preset.empty')} />
              </If>
              <Each of={forType(activeType())} key={(preset) => preset.id}>
                {(preset, index) => (
                  <PresetRow
                    preset={preset()}
                    index={index()}
                    total={forType(activeType()).length}
                    onInvalid={() => error.set(t('preset.invalid'))}
                    onDuplicate={() => error.set(t('preset.duplicate'))}
                  />
                )}
              </Each>
            </View>
          </SettingsCard>
        </Scroll>
      </View>
    </View>
  )
}
