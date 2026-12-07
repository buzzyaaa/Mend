import { Scroll, signal, Text, View } from 'nsh'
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
import {
  CardHeader,
  EmptyState,
  SettingsCard,
  SoftButton,
  SoftTab,
  SoftTabs,
  TextField,
} from './ui'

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
      <SoftButton
        icon="check"
        accessibilityLabel={t('common.save')}
        tooltip={t('common.save')}
        iconSize={14}
        disabled={!editing() || busy()}
        onPress={() => void commit()}
      />
      <SoftButton
        icon="arrow-up"
        accessibilityLabel={t('entry.moveUp')}
        tooltip={t('entry.moveUp')}
        iconSize={14}
        disabled={props.index === 0 || busy()}
        onPress={() => void movePreset(props.preset, -1)}
      />
      <SoftButton
        icon="arrow-down"
        accessibilityLabel={t('entry.moveDown')}
        tooltip={t('entry.moveDown')}
        iconSize={14}
        disabled={props.index === props.total - 1 || busy()}
        onPress={() => void movePreset(props.preset, 1)}
      />
      <SoftButton
        icon="trash"
        accessibilityLabel={t('common.delete')}
        tooltip={t('common.delete')}
        iconSize={14}
        tone="danger"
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
      {/* 表单卡片固定在顶部，不随预设列表滚动。 */}
      <View class="mx-auto w-full max-w-[980px] shrink-0 px-6 pt-6">
        {/* 页头并入首张卡片：标题/说明 + 右上角返回密码列表，表单收成同一行。 */}
        <SettingsCard>
          <CardHeader
            icon="plus"
            title={t('preset.title')}
            hint={t('preset.hint')}
            action={
              <SoftButton
                icon="list"
                label={t('entry.listTitle')}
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
              <SoftButton
                label={t('preset.addFor', { type: typeLabel(activeType()) })}
                tone="primary"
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
      </View>

      {/* 列表卡片占满剩余高度：标题与类型切换固定，只有下面的行区域滚动。 */}
      <View
        class="mx-auto min-h-0 w-full max-w-[980px] flex-1 px-6"
        style={{ paddingTop: PANEL_METRICS.inset, paddingBottom: PANEL_METRICS.inset }}
      >
        <SettingsCard class="h-full min-h-0">
          <View class="shrink-0">
            <CardHeader icon="clipboard-list" title={t('preset.listTitle')} />
          </View>
          <SoftTabs class="shrink-0">
            <Each of={TYPES} key={(type) => type}>
              {(type) => (
                <SoftTab
                  label={`${typeLabel(type())} (${forType(type()).length})`}
                  selected={activeType() === type()}
                  onPress={() => {
                    activeType.set(type())
                    resetForm()
                  }}
                />
              )}
            </Each>
          </SoftTabs>

          <Scroll class="min-h-0 flex-1" contentClass="gap-1.5 pb-1">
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
          </Scroll>
        </SettingsCard>
      </View>
    </View>
  )
}
