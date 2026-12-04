import { computed, Text, token, View } from 'nsh'
import { Menu, MenuItem } from 'nsh/base'
import { t } from 'nsh/i18n'

import { preferences, setColumnVisible } from '../lib/preferences'
import type { ColumnKey } from '../lib/types'
import { Icon } from './Icon'
import { ActionButton } from './ui'

/** 三个可配置列（标签已并入标题，账号/密码与邮箱/手机号各合成一格）；
 *  label 存 key 而不是 t() 结果，保证切换语言时文案跟着变。 */
const COLUMNS: ReadonlyArray<{ key: ColumnKey; labelKey: string }> = [
  { key: 'credentials', labelKey: 'entry.columnCredentials' },
  { key: 'contact', labelKey: 'entry.columnContact' },
  { key: 'notes', labelKey: 'entry.columnNotes' },
]

/** 列表列显示配置：无 props。
 *  每项 `checked` 绑定 `preferences().visibleColumns[col]`，`closeOnSelect={false}`
 *  让菜单保持展开，可连续开关多列。
 *  保底：至少保留一列可见——已是最后一列可见时禁用该项，禁止把它也关掉。 */
export function ColumnConfigMenu(props: { disabled?: boolean } = {}) {
  const visibleCount = computed(
    () => COLUMNS.filter((col) => preferences().visibleColumns[col.key]).length,
  )

  // 卡片视图下列配置不适用：按钮保持显示但禁用置灰，鼠标悬停显示禁止光标。
  const trigger = (
    <ActionButton
      icon="settings"
      label={t('entry.columns')}
      testID="column-config"
      disabled={props.disabled}
      class={props.disabled ? 'opacity-45 cursor-not-allowed hover:bg-card' : ''}
    />
  )

  return (
    <Menu
      placement="bottom"
      align="start"
      offset={6}
      popupClass="min-w-[176px] rounded-lg border border-border bg-popover p-1.5 shadow-lg"
      trigger={trigger}
    >
      {COLUMNS.map((col) => {
        // signal 读取必须包成函数再在 JSX 属性里调用，nsh 才会逐次追踪。
        // 写成 const 快照会让 checked 与对勾停在首次渲染的值（列显隐却正常，因为 DataTable 直接读 signal）。
        const visible = () => preferences().visibleColumns[col.key]
        const locked = () => visible() && visibleCount() === 1
        return (
          <MenuItem
            checked={visible()}
            closeOnSelect={false}
            // 最后一列可见时禁止取消，避免出现只剩标题的空列表。
            disabled={locked()}
            class={
              'h-8 w-[176px] flex-row items-center rounded px-2 transition ' +
              (locked() ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-accent')
            }
            accessibilityLabel={t(col.labelKey)}
            testID={`column-toggle-${col.key}`}
            onSelect={() => setColumnVisible(col.key, !visible())}
          >
            <View class="w-full flex-row items-center justify-between gap-2">
              <Text
                class={
                  locked() ? 'text-xs text-muted-foreground' : 'text-xs text-popover-foreground'
                }
              >
                {t(col.labelKey)}
              </Text>
              {/* 对勾固定在最右侧且始终占位，避免显隐时文字左右跳动。 */}
              <View class="w-4 shrink-0 items-center justify-center">
                <If when={visible()}>
                  <View testID={`column-check-${col.key}`} class="items-center justify-center">
                    <Icon name="check" size={12} color={token('primary')} />
                  </View>
                </If>
              </View>
            </View>
          </MenuItem>
        )
      })}
    </Menu>
  )
}
