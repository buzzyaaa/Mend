import { List, platform, signal, Text, View, windowSize, type ListRef } from 'nsh'
import { Scrollbar } from 'nsh/base'
import { t } from 'nsh/i18n'

import { currentCategoryId, displayedEntries, entryNotes, loadMoreEntries } from '../lib/state'
import type { EntrySummary } from '../lib/types'
import {
  categoryOf,
  contactRows,
  credentialsRows,
  EntryActions,
  EntryCheckbox,
  EntryFieldPair,
  EntryNotesCell,
  EntryTitleCell,
} from './EntryCells'

type NshNode = ReturnType<typeof View>

/** 卡片视图的玻璃配色：主色系浅蓝半透明面，随主题 token 自动切日夜。 */
const CARD_GLASS_CLASS =
  'border border-primary/15 bg-accent/40 shadow-sm transition-colors hover:bg-accent/60'
/** 卡片内嵌的字段区 / 备注区：比卡片面更透一层的白底，形成浅浅的内衬。 */
const CARD_INSET_CLASS = 'bg-card/40'

/** 卡片视图按窗口宽度自适应列数，窄屏一列，宽屏最多四列。 */
function cardColumns(): number {
  const width = windowSize().width
  if (platform.idiom === 'phone' || width < 560) return 1
  if (width < 900) return 2
  if (width < 1400) return 3
  return 4
}

function EntryCard(props: { entry: () => EntrySummary }) {
  const entry = props.entry
  const category = () => categoryOf(entry())

  return (
    <View class={`gap-2 rounded-xl p-3 ${CARD_GLASS_CLASS}`} accessibilityLabel={entry().title}>
      <View class="flex-row items-start gap-2">
        <View class="min-w-0 flex-1">
          <EntryTitleCell entry={entry} category={category} card />
        </View>
        <View class="h-6 w-6 shrink-0">
          <EntryCheckbox entry={entry} />
        </View>
      </View>

      {/* 分类放在账号上方；点开具体分组后 currentCategoryId 非空，卡片里不再重复显示。 */}
      <If when={!currentCategoryId()}>
        <Text class="text-[10px] text-muted-foreground" testID="card-category">
          {category()?.name ?? t('entry.uncategorized')}
        </Text>
      </If>

      <View class={`gap-1 rounded-lg px-2 py-2 ${CARD_INSET_CLASS}`}>
        <EntryFieldPair rows={() => credentialsRows(entry())} card />
        <EntryFieldPair rows={() => contactRows(entry())} card />
      </View>

      <View class="gap-2 border-t border-primary/15 pt-2">
        {/* 备注独占横线下方一块区域，最多 5 行；空备注完全不渲染，一点占位都不留。 */}
        <If when={Boolean(entryNotes()[entry().id]?.trim())}>
          <View class={`rounded-md px-2 py-2 ${CARD_INSET_CLASS}`} testID="card-notes">
            <EntryNotesCell entry={entry} card />
          </View>
        </If>
        <View class="flex-row justify-end">
          <EntryActions entry={entry} card />
        </View>
      </View>
    </View>
  )
}

/** 卡片视图仍是虚拟化的 List，只挂载视野里的卡片；滚动条用 nsh Scrollbar。 */
export function EntryCardList(props: { empty: NshNode }) {
  const listRef = signal<ListRef | null>(null)

  return (
    <View class="relative mx-4 mb-1 min-h-0 flex-1 overflow-hidden">
      <List
        ref={(ref) => listRef.set(ref)}
        each={displayedEntries()}
        keyExtractor={(item) => item.id}
        numColumns={cardColumns()}
        estimatedItemSize={180}
        loadMoreThreshold={1}
        onLoadMore={() => loadMoreEntries()}
        scrollbar={false}
        class="h-full w-full"
        contentClass="gap-3 pb-3 pr-3"
        empty={props.empty}
      >
        {(item) => <EntryCard entry={item} />}
      </List>
      <Scrollbar
        scroll={listRef() ?? undefined}
        mode="hover"
        motion={{ idle: 1200, enter: 120, exit: 240 }}
        accessibilityLabel={t('entry.listTitle')}
        class="absolute inset-y-0 right-0 w-3 items-end p-0.5"
        thumbClass="w-1.5 rounded-full bg-muted-foreground/60 transition-all group-hover:w-2 hover:bg-muted-foreground/90 active:w-2"
      />
    </View>
  )
}
