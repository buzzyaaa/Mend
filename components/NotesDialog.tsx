import {
  cleanup,
  effect,
  Scroll,
  signal,
  Text,
  View,
  windowSize,
  type ScrollEvent,
  type ScrollRef,
} from 'nsh'
import { Dialog, TextView } from 'nsh/base'
import { t } from 'nsh/i18n'

import { entryNotes, notesEditor, saveEntryNotes } from '../lib/state'
import {
  ActionButton,
  IconButton,
  MODAL_BACKDROP_CLASS,
  MODAL_CLASS,
  ModalFrame,
  TextField,
} from './ui'

const PANE_HEIGHT = 300
/** 左侧源码行高（pt）。固定行高才能把滚动偏移直接换算成源行号。 */
const LINE_HEIGHT = 20
/** 左侧输入框上下内边距：行 0 顶部在内容坐标 EDITOR_PAD 处；右侧预览外框的 p-3 与之相同。 */
const EDITOR_PAD = 12
/** 两栏底部的固定留白（仅内容超过一屏时才有）：滚到底时最后一行正好停在视口顶部，
 *  且左右两栏末尾结构一致，一侧到底另一侧也到底。 */
const BOTTOM_PAD = PANE_HEIGHT - LINE_HEIGHT - 2 * EDITOR_PAD
/** 两次同步的最小间隔；窗口内的滚动事件留到窗口结束后补发一次，终态不丢。 */
const SYNC_INTERVAL = 40
/** 程序 scrollTo 之后，目标侧这么久内的 onScroll 都视为回环（忽略）。
 *  首次滚动时预览布局可能较慢、回声晚于两三帧才到：窗口太短会把它当成用户反向滚动，
 *  把源侧拉回去，表现为「第一次滚动卡一下」。 */
const ECHO_WINDOW = 200

type Side = 'editor' | 'preview'
const OTHER: Record<Side, Side> = { editor: 'preview', preview: 'editor' }

/** 备注编辑弹窗：无 props，完全由 `notesEditor()` 驱动。
 *  - null   → 不渲染（Dialog 被 `<If>` 摘掉）
 *  - 字符串 → 以该 id 打开，初值取 `entryNotes()[id]`
 *  关闭统一走 `notesEditor.set(null)`；保存时先 `saveEntryNotes` 再关闭。
 *
 *  滚动同步复刻 VSCode Markdown 预览：**按源行号对齐**，不是按像素比例。
 *  两侧都逐行记下真实的 y/高度（相当于 VSCode 的 data-line），双向用行号互相对位：
 *  右侧是逐行渲染的预览，天然有锚点；左侧是输入框，源码行会折行、行高不固定，
 *  所以另挂一列隐藏的逐行文本把真实行位置量出来（见 JSX 里的「隐藏测量列」）。 */
export function NotesDialog() {
  // 组件函数只跑一次（Solid 语义）：用 effect 在每次「打开」时把编辑文本
  // 重置成该条目的备注，避免上次编辑的内容被带到下一条。
  const text = signal('')
  const editorScroll = signal<ScrollRef | null>(null)
  const previewScroll = signal<ScrollRef | null>(null)
  const editorContentHeight = signal(0)
  // 右侧内容总高（不含底部留白），由内容容器的 onLayout 写入。
  const previewContentHeight = signal(0)

  // 右侧每一源行的实际布局：y 与高度，由 onLayout 写入。
  // 用普通数组而非 signal：布局回调里写 signal 会触发重渲染→再次布局的循环。
  let lineY: number[] = []
  let lineH: number[] = []
  // 左侧每一源行的实际位置：源码行会折行，一行可能占好几个视觉行，行高并不固定，
  // 所以不能按「行号 × 行高」换算。输入框不对外暴露行位置，改由隐藏测量列量出。
  let editorLineY: number[] = []
  let editorLineH: number[] = []
  /** 各侧最近一次事件的位置：无位移的重复事件不同步。 */
  const lastOffset: Record<Side, number> = { editor: -1, preview: -1 }
  /** 我方 scrollTo 的时刻：目标侧在 ECHO_WINDOW 内的事件视为回环，不反向同步。 */
  const echoAt: Partial<Record<Side, number>> = {}
  let lastSyncAt = 0
  // 节流窗口内的事件留到最后补发一次，保证终态一致。
  let pending: { side: Side; event: ScrollEvent } | null = null
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  cleanup(() => {
    if (flushTimer !== null) clearTimeout(flushTimer)
  })

  effect(() => {
    const id = notesEditor()
    if (id !== null) {
      text.set(entryNotes()[id] ?? '')
      editorContentHeight.set(0)
      previewContentHeight.set(0)
      lineY = []
      lineH = []
      editorLineY = []
      editorLineH = []
      lastOffset.editor = -1
      lastOffset.preview = -1
      echoAt.editor = undefined
      echoAt.preview = undefined
      lastSyncAt = 0
      pending = null
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
    }
  })

  function close() {
    notesEditor.set(null)
  }

  function save() {
    const id = notesEditor()
    if (id === null) return
    saveEntryNotes(id, text())
    // saveEntryNotes 内部会 toast；这里同步关闭，toast 由主界面的 ToastHost 显示。
    notesEditor.set(null)
  }

  const lines = () => text().split('\n')

  /** 左侧输入框的实际高度：文本高 + 上下内边距，至少一屏（内容少时不足一屏也不出滚动）。 */
  const editorBox = () => Math.max(PANE_HEIGHT, editorContentHeight() + 2 * EDITOR_PAD)
  /** 内容超过一屏时才加底部留白：内容少时两栏都完全不能滚，滚轮没有任何位移。 */
  const editorSpaced = () => editorContentHeight() + 2 * EDITOR_PAD > PANE_HEIGHT
  const previewSpaced = () => previewContentHeight() > PANE_HEIGHT

  /** 某一侧当前的滚动范围（内容高 - 视口高）；内容量还没测到时返回 NaN。 */
  function scrollRange(side: Side): number {
    if (side === 'editor') {
      if (editorContentHeight() <= 0) return NaN
      return editorBox() + (editorSpaced() ? BOTTOM_PAD : 0) - PANE_HEIGHT
    }
    if (previewContentHeight() <= 0) return NaN
    return previewContentHeight() + (previewSpaced() ? BOTTOM_PAD : 0) - PANE_HEIGHT
  }

  function setLineLayout(index: number, y: number, height: number) {
    lineY[index] = y
    lineH[index] = height
  }

  /** 左侧测量列的行位置：相对测量列算出的 y 加上输入框内边距，就是滚动坐标。 */
  function setEditorLineLayout(index: number, y: number, height: number) {
    editorLineY[index] = y + EDITOR_PAD
    editorLineH[index] = height
  }

  /** 行号 → 纵向位置。`ys`/`hs` 是该侧每行的真实锚点；还没测到就按行高均分兜底。
   *  两栏内容都从 EDITOR_PAD 起，兜底用同一个起点。 */
  function lineToOffset(line: number, ys: number[], hs: number[]): number {
    const count = lines().length
    if (count === 0) return 0
    const index = Math.max(0, Math.min(count - 1, Math.floor(line)))
    const y = ys[index] ?? EDITOR_PAD + index * LINE_HEIGHT
    const height = hs[index] ?? LINE_HEIGHT
    return y + Math.max(0, Math.min(1, line - index)) * height
  }

  /** 纵向位置 → 行号：找到视口顶部所在的行，行内按高度比例插值。 */
  function offsetToLine(position: number, ys: number[], hs: number[]): number {
    const count = lines().length
    if (count === 0) return 0
    // 没有锚点（测量列还没跑）时退回按行高均分。
    if (ys.length === 0) {
      return Math.max(0, Math.min(count - 1, (position - EDITOR_PAD) / LINE_HEIGHT))
    }
    let index = 0
    for (let i = count - 1; i >= 0; i--) {
      const y = ys[i]
      if (y !== undefined && position >= y) {
        index = i
        break
      }
    }
    const top = ys[index] ?? 0
    const height = hs[index] ?? LINE_HEIGHT
    return index + Math.max(0, Math.min(1, (position - top) / Math.max(1, height)))
  }

  /** 左侧测量列是否可信：首行有真实高度、第二行在其下方，且各行总高与输入框报告的
   *  内容高基本一致。不一致说明换行点不同（字号/内边距没对上），退回按行高均分，
   *  免得对位到完全错的地方。 */
  const NO_ANCHORS: number[] = []
  function editorAnchors(): number[] {
    const count = lines().length
    const firstHeight = editorLineH[0]
    if (count === 0 || firstHeight === undefined || firstHeight <= 0) return NO_ANCHORS
    const firstY = editorLineY[0] ?? 0
    if (count > 1) {
      const secondY = editorLineY[1]
      if (secondY === undefined || secondY <= firstY) return NO_ANCHORS
    }
    const last = editorLineY[count - 1]
    const lastHeight = editorLineH[count - 1]
    if (last === undefined || lastHeight === undefined) return NO_ANCHORS
    const reported = editorContentHeight()
    if (reported > 0 && Math.abs(last + lastHeight - reported) > 80) return NO_ANCHORS
    return editorLineY
  }

  /** 把源侧的当前视口位置对位到目标侧。 */
  function apply(side: Side, event: ScrollEvent, now: number) {
    lastSyncAt = now
    const to = OTHER[side]
    const ref = to === 'editor' ? editorScroll() : previewScroll()
    if (!ref) return
    const offset = event.offset.y
    // 源侧范围以事件自带的尺寸为准（与 offset 来自同一帧）。
    const sourceRange = Math.max(0, event.contentSize.height - event.size.height)
    const targetRange = scrollRange(to)
    let y: number
    if (offset <= 0.5) {
      // 到顶：目标侧也精确到顶。
      y = 0
    } else if (sourceRange > 0 && offset >= sourceRange - 1 && !Number.isNaN(targetRange)) {
      // 到底：两侧同时到底。按行映射会停在最后一行中间，留一截没滚完。
      y = targetRange
    } else {
      // 两侧都先反查行号再定位到对方，行号是唯一可靠的共同坐标。
      const editorYs = editorAnchors()
      y =
        side === 'editor'
          ? lineToOffset(offsetToLine(offset, editorYs, editorLineH), lineY, lineH)
          : lineToOffset(offsetToLine(offset, lineY, lineH), editorYs, editorLineH)
    }
    echoAt[to] = now
    ref.scrollTo({ y, animated: false })
  }

  function flushPending() {
    flushTimer = null
    const next = pending
    pending = null
    if (next) apply(next.side, next.event, Date.now())
  }

  function handleScroll(side: Side, event: ScrollEvent) {
    const offset = event.offset.y
    const same = Math.abs(offset - lastOffset[side]) < 0.5
    lastOffset[side] = offset
    const now = Date.now()
    const echoed = echoAt[side]
    // 刚被我方 scrollTo 过去的那一下（含平台平滑滚动的中间帧）：吃掉，不反向同步。
    if (echoed !== undefined && now - echoed < ECHO_WINDOW) return
    if (same) return
    const wait = SYNC_INTERVAL - (now - lastSyncAt)
    if (wait > 0) {
      pending = { side, event }
      if (flushTimer === null) flushTimer = setTimeout(flushPending, wait)
      return
    }
    apply(side, event, now)
  }

  const TEXTVIEW_CLASSES = {
    heading1: 'text-sm font-semibold',
    heading2: 'text-xs font-semibold',
    heading3: 'text-xs font-semibold',
    code: 'font-mono bg-muted',
    link: 'text-primary underline',
  }

  return (
    <If when={notesEditor() !== null}>
      <Dialog
        open={true}
        closeOnBackdropPress={false}
        animation="fade"
        accessibilityLabel={t('entry.editNotes')}
        class={MODAL_CLASS}
        backdropClass={MODAL_BACKDROP_CLASS}
        style={{ width: 960, maxWidth: '94%' }}
        onCancel={close}
      >
        <ModalFrame
          class="overflow-hidden rounded-xl border border-border bg-card shadow-xl"
          maxHeight={Math.max(360, windowSize().height - 72)}
        >
          <View class="gap-3 p-4">
            <View class="flex-row items-center justify-between">
              <Text class="text-sm font-semibold text-foreground">{t('entry.editNotes')}</Text>
              <IconButton icon="close" label={t('common.close')} onPress={close} />
            </View>

            {/* 两栏标题（在滚动区外，滚动时不跟着走）。 */}
            <View class="flex-row gap-3">
              <Text class="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
                {t('entry.notesEdit')}
              </Text>
              <Text class="min-w-0 flex-1 text-xs font-medium text-muted-foreground">
                {t('entry.notesPreview')}
              </Text>
            </View>

            <View class="flex-row gap-3">
              {/* 左：源码。关掉弹性越界（bounces）：内容不足一屏时滚轮不会把输入框顶出去再弹回。
                 行位置由下面的隐藏测量列量出（源码行会折行，行高不固定，不能按行号乘行高换算）。 */}
              <View class="min-w-0 flex-1">
                <Scroll
                  ref={(ref) => editorScroll.set(ref)}
                  onScroll={(event) => handleScroll('editor', event)}
                  bounces={false}
                  class="rounded-md border border-input bg-background"
                  style={{ height: PANE_HEIGHT }}
                  testID="notes-input"
                >
                  <TextField
                    value={text()}
                    onChange={text.set}
                    multiline
                    scrollbar={false}
                    frameless
                    placeholder={t('entry.notesPlaceholder')}
                    accessibilityLabel={t('entry.notes')}
                    class="w-full"
                    style={{
                      // 高度必须盖住「文本高 + 上下内边距」：留一点余量，输入框内部就再也
                      // 没有可滚空间，滚轮不会先滚输入框再链到外层（两段滚动会卡一下）。
                      height: editorBox(),
                      lineHeight: LINE_HEIGHT,
                      paddingTop: EDITOR_PAD,
                      paddingBottom: EDITOR_PAD,
                      paddingLeft: 12,
                      paddingRight: 12,
                    }}
                    onContentSizeChange={(event) => editorContentHeight.set(event.size.height)}
                  />
                  {/* 隐藏测量列：输入框不暴露每行的位置，而源码行会折行（一行可能占几个
                      视觉行，行高不固定），没法按「行号 × 行高」换算。这里用同宽、同字号、
                      同行高的逐行文本量出真实行位置；0 高度裁剪，看不见也不影响布局。 */}
                  <View class="overflow-hidden" style={{ height: 0 }}>
                    <View style={{ paddingLeft: 12, paddingRight: 12 }}>
                      <Each of={lines()} key="index">
                        {(line, index) => (
                          <Text
                            style={{ fontSize: 12, lineHeight: LINE_HEIGHT, flexShrink: 0 }}
                            onLayout={(event) =>
                              setEditorLineLayout(
                                index(),
                                event.bounds.origin.y,
                                event.bounds.size.height,
                              )
                            }
                          >
                            {line().length > 0 ? line() : ' '}
                          </Text>
                        )}
                      </Each>
                    </View>
                  </View>
                  <View style={{ height: editorSpaced() ? BOTTOM_PAD : 0 }} />
                </Scroll>
              </View>

              {/* 右：逐行渲染的预览。每行一个带 onLayout 的 View，记下 y/高度作为
                  源行的位置锚点（VSCode 的 data-line），行内内容仍是完整 Markdown。 */}
              <View class="min-w-0 flex-1">
                <Scroll
                  ref={(ref) => previewScroll.set(ref)}
                  onScroll={(event) => handleScroll('preview', event)}
                  bounces={false}
                  class="rounded-md border border-input bg-background"
                  style={{ height: PANE_HEIGHT }}
                  testID="notes-preview-scroll"
                >
                  <View class="p-3" style={{ flexShrink: 0 }}>
                    {/* 只量内容本身（不含底部留白），留白是否显示取决于这个高度。 */}
                    <View
                      onLayout={(event) => {
                        // 只在变化时写，避免布局回调与 signal 互相触发。
                        const height = event.bounds.size.height + 2 * EDITOR_PAD
                        if (previewContentHeight() !== height) previewContentHeight.set(height)
                      }}
                    >
                      <Each of={lines()} key="index">
                        {(line, index) => (
                          <View
                            onLayout={(event) =>
                              // bounds 相对父视图（内层容器），它在 p-3 容器内边距之下：
                              // 换算成滚动坐标要加上 EDITOR_PAD，与左侧「行 0 在 EDITOR_PAD 处」一致。
                              setLineLayout(
                                index(),
                                event.bounds.origin.y + EDITOR_PAD,
                                event.bounds.size.height,
                              )
                            }
                            style={{ flexShrink: 0, minHeight: LINE_HEIGHT }}
                          >
                            <If when={line().trim().length > 0}>
                              <TextView
                                markdown={line()}
                                testID="notes-preview-text"
                                selectable
                                links="open"
                                class="text-xs text-foreground"
                                classes={TEXTVIEW_CLASSES}
                              />
                            </If>
                          </View>
                        )}
                      </Each>
                      <If when={text().trim().length === 0}>
                        <Text class="text-xs text-muted-foreground">{t('entry.noNotes')}</Text>
                      </If>
                    </View>
                    <View style={{ height: previewSpaced() ? BOTTOM_PAD : 0 }} />
                  </View>
                </Scroll>
              </View>
            </View>

            <View class="flex-row justify-end gap-2 pt-1">
              <ActionButton label={t('common.cancel')} variant="ghost" onPress={close} />
              <ActionButton
                label={t('common.save')}
                variant="primary"
                icon="check"
                onPress={save}
              />
            </View>
          </View>
        </ModalFrame>
      </Dialog>
    </If>
  )
}
