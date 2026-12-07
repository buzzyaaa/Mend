import {
  computed,
  List,
  platform,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type ScrollRef,
} from 'nsh'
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

/** 轮询分列：第 i 条进第 i % n 列，保持「最近更新」从左到右的阅读顺序。
 *  每列独立堆叠，有备注的卡片只撑高自己那一列，不再有整行等高留下的参差空白。 */
function splitColumns(entries: EntrySummary[], columns: number): EntrySummary[][] {
  const result: EntrySummary[][] = Array.from({ length: columns }, () => [])
  entries.forEach((entry, index) => result[index % columns].push(entry))
  return result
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

/** 卡片视图 = 瀑布流：外层一个 Scroll 统一滚动和滚动条，每列一个 viewport="parent" 的
 *  List 独立堆叠（只对父 Scroll 视口虚拟化，保留按需挂载）。不能再用 List 的 numColumns，
 *  它按「整行等高」布局，会把有备注的卡片那一行全部撑高，造成上下间距参差。 */
export function EntryCardList(props: { empty: NshNode }) {
  const scrollRef = signal<ScrollRef | null>(null)
  const columns = computed(() => splitColumns(displayedEntries(), cardColumns()))

  return (
    <View class="relative mx-4 mb-1 min-h-0 flex-1 overflow-hidden">
      <If when={displayedEntries().length > 0} else={props.empty}>
        <Scroll
          ref={(ref) => scrollRef.set(ref)}
          scrollbar={false}
          class="h-full w-full"
          contentClass="flex-row gap-3 pb-3 pr-3"
        >
          <Each of={columns()} key="index">
            {(column) => (
              <List
                each={column()}
                keyExtractor={(item) => item.id}
                viewport="parent"
                estimatedItemSize={180}
                loadMoreThreshold={1}
                onLoadMore={() => loadMoreEntries()}
                class="min-w-0 flex-1"
                contentClass="gap-3"
              >
                {(item) => <EntryCard entry={item} />}
              </List>
            )}
          </Each>
        </Scroll>
      </If>
      <Scrollbar
        scroll={scrollRef() ?? undefined}
        mode="hover"
        motion={{ idle: 1200, enter: 120, exit: 240 }}
        accessibilityLabel={t('entry.listTitle')}
        class="absolute inset-y-0 right-0 w-3 items-end p-0.5"
        thumbClass="w-1.5 rounded-full bg-muted-foreground/60 transition-all group-hover:w-2 hover:bg-muted-foreground/90 active:w-2"
      />
    </View>
  )
}
