import { Text, token, View, windowSize } from 'nsh'
import { Input } from 'nsh/base'
import { t } from 'nsh/i18n'

import {
  clearSelection,
  copySelectedEntries,
  currentCategoryId,
  entryEditor,
  fieldsLoading,
  isArchiveView,
  isTrashView,
  keyword,
  requestDeleteSelected,
  selectedIds,
  setKeyword,
  setShowPasswords,
  setSortMode,
  setViewMode,
  showPasswords,
  sortBy,
  viewMode,
  visibleEntries,
} from '../lib/state'
import { PANEL_METRICS } from '../lib/panel-metrics'
import type { SortMode } from '../lib/types'
import { ColumnConfigMenu } from './ColumnConfigMenu'
import { EntryCardList } from './EntryCardList'
import { EntryDataTable } from './EntryDataTable'
import { Icon } from './Icon'
import { LiquidGlass } from './LiquidGlass'
import {
  ActionButton,
  EmptyState,
  IconButton,
  SelectField,
  SoftButton,
  SOFT_FIELD_CLASS,
} from './ui'

const SORT_OPTIONS: { value: SortMode; titleKey: string }[] = [
  { value: 'updated', titleKey: 'entry.sortUpdated' },
  { value: 'title', titleKey: 'entry.sortTitle' },
  { value: 'favorite', titleKey: 'entry.sortFavorite' },
  { value: 'manual', titleKey: 'entry.sortManual' },
]

/** 搜索框与右侧新增按钮作为一组居中：大卡片 61%，1000px 以下小屏放宽到 90%。 */
const searchWidth = () => (windowSize().width < 1000 ? '90%' : '61%')

function ColumnHeader() {
  return (
    <>
      {/* 第一行：搜索框 + 右侧圆形新增按钮作为一组居中，宽度按卡片比例。 */}
      <View class="flex-row justify-center px-4 pt-3">
        <View class="flex-row items-center gap-2" style={{ width: searchWidth() }}>
          <View
            class={`relative h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-full ${SOFT_FIELD_CLASS} px-2.5`}
          >
            <Icon name="search" size={16} color={token('muted-foreground')} />
            <Input
              value={keyword()}
              onChange={(event) => setKeyword(event.value)}
              placeholder={t('entry.searchPlaceholder')}
              accessibilityLabel={t('entry.searchPlaceholder')}
              class="min-w-0 flex-1 border-0 bg-transparent px-0 py-0.5 text-xs text-foreground placeholder:text-muted-foreground"
              style={{
                color: token('foreground'),
                fontSize: 12,
                placeholderColor: token('muted-foreground'),
                caretColor: token('foreground'),
              }}
            />
            <If when={keyword().length > 0}>
              <IconButton
                icon="close"
                label={t('common.close')}
                size={12}
                class="absolute right-1.5 top-1.5 h-6 w-6"
                onPress={() => setKeyword('')}
              />
            </If>
          </View>
          <SoftButton
            icon="plus"
            round
            tone="primary"
            iconSize={16}
            accessibilityLabel={t('entry.add')}
            tooltip={t('entry.add')}
            testID="add-entry"
            onPress={() => entryEditor.set({ id: null, categoryId: currentCategoryId() })}
          />
        </View>
      </View>

      {/* 第二行：全部控件居中，统一 icon + 文字按钮样式，排序选择框排第一。 */}
      <View class="flex-row flex-wrap items-center justify-center gap-2 px-4 pb-1 pt-2.5">
        <If when={!isTrashView() && !isArchiveView()}>
          <SelectField
            items={SORT_OPTIONS.map((option) => ({
              value: option.value,
              title: t(option.titleKey),
            }))}
            value={sortBy()}
            onChange={(value) => {
              if (value) setSortMode(value as SortMode)
            }}
            class="w-28"
          />
        </If>
        <SoftButton
          label={t('entry.listView')}
          icon="list"
          active={viewMode() === 'list'}
          testID="view-list"
          onPress={() => setViewMode('list')}
        />
        <SoftButton
          label={t('entry.cardView')}
          icon="grid"
          active={viewMode() === 'card'}
          testID="view-card"
          onPress={() => setViewMode('card')}
        />
        <SoftButton
          icon={showPasswords() ? 'eye' : 'eye-off'}
          label={t('entry.showPasswords')}
          active={showPasswords()}
          onPress={() => setShowPasswords(!showPasswords())}
        />
        <ColumnConfigMenu disabled={viewMode() !== 'list'} />
      </View>
    </>
  )
}

export function EntryList(props: { glass?: boolean } = {}) {
  const count = () => visibleEntries().length
  const selectedCount = () => selectedIds().size
  const filtering = () => keyword().trim().length > 0

  const empty = (
    <EmptyState
      icon={isTrashView() ? 'trash' : isArchiveView() ? 'archive' : filtering() ? 'search' : 'key'}
      title={
        isTrashView()
          ? t('trash.empty')
          : isArchiveView()
            ? t('entry.emptyInBucket')
            : filtering()
              ? t('entry.empty')
              : t('entry.emptyInBucket')
      }
      hint={filtering() ? t('entry.emptyHint') : undefined}
      action={
        filtering() ? (
          <ActionButton
            label={t('entry.clearFilters')}
            variant="secondary"
            onPress={() => setKeyword('')}
          />
        ) : !isTrashView() && !isArchiveView() ? (
          <ActionButton
            label={t('entry.add')}
            icon="plus"
            variant="secondary"
            onPress={() => entryEditor.set({ id: null, categoryId: currentCategoryId() })}
          />
        ) : undefined
      }
    />
  )

  const body = (
    <View class="flex-1 min-h-0">
      <ColumnHeader />

      <If when={viewMode() === 'list'}>
        <EntryDataTable empty={empty} />
      </If>
      <If when={viewMode() === 'card'}>
        <EntryCardList empty={empty} />
      </If>

      {/* 底部：记录总数（无分页）+ 多选批量操作 + 加载更多指示。
          固定最小高度预留按钮（h-6 = 24px + pt-2 = 8px + border 1px），
          选中与否整行高度不变，不会把上面的表格顶得跳动。 */}
      <View
        class="mx-4 mb-2 flex-row items-center justify-center gap-3 border-t border-primary/40 pt-2"
        style={{ minHeight: 34 }}
      >
        <Text class="text-[11px] font-medium text-foreground">{t('entry.listTitle')}</Text>
        <Text class="text-[11px] text-muted-foreground">
          {t('entry.records', { count: count() })}
        </Text>
        <If when={selectedCount() > 0}>
          <Text class="text-[11px] text-primary">
            {t('entry.selectedCount', { count: selectedCount() })}
          </Text>
          <ActionButton
            label={t('entry.copyAll')}
            icon="copy"
            variant="ghost"
            class="h-6"
            onPress={() => void copySelectedEntries()}
          />
          <ActionButton
            label={t('entry.deleteSelected')}
            icon="trash"
            variant="danger-ghost"
            class="h-6"
            testID="delete-selected"
            onPress={requestDeleteSelected}
          />
          <ActionButton
            label={t('entry.clearSelection')}
            variant="ghost"
            class="h-6"
            testID="clear-selection"
            onPress={clearSelection}
          />
        </If>
        <If when={fieldsLoading()}>
          <Text class="text-[11px] text-muted-foreground">{t('entry.loadingMore')}</Text>
        </If>
      </View>
    </View>
  )

  // 桌面版：与左侧分类面板同款玻璃卡片。左侧留白由分类面板自己负责，
  // 这里只留上下和右边，避免两处边距叠加出双倍缝隙。
  // 手机端嵌在整页里，保持贴边不加卡片。
  return (
    <View
      class="h-full w-full"
      style={
        props.glass
          ? {
              paddingTop: PANEL_METRICS.inset,
              paddingBottom: PANEL_METRICS.inset,
              paddingRight: PANEL_METRICS.inset,
            }
          : undefined
      }
    >
      <If when={!!props.glass}>
        <LiquidGlass
          class="h-full w-full"
          radius={PANEL_METRICS.radius}
          specular={0.2}
          tintAlpha={0.36}
        >
          {body}
        </LiquidGlass>
      </If>
      <If when={!props.glass}>
        <View class="h-full w-full">{body}</View>
      </If>
    </View>
  )
}
