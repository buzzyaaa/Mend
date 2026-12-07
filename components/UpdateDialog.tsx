import { Scroll, Text, token, View, windowSize } from 'nsh'
import { Dialog, TextView } from 'nsh/base'
import { t } from 'nsh/i18n'

import {
  closeUpdatePrompt,
  isShellOnlyUpdate,
  latestVersionNotes,
  startUpdate,
  updateApp,
  updatePackage,
  updatePackageReady,
} from '../lib/update'
import { preferences } from '../lib/preferences'
import { updatePromptOpen, updateTarget } from '../lib/state'

import { Icon } from './Icon'
import { MODAL_BACKDROP_CLASS, MODAL_CLASS, ModalFrame, SoftButton } from './ui'

/** 更新确认弹窗：固定高度，Changelog 区域独立滚动，底部两个操作按钮。
 *  代码包已在本地校验通过（上次下载完没重启成功）时，标题下方提示
 *  「无需重新下载」，按钮变为直接安装。 */
export function UpdateDialog() {
  const isPackage = () => updateTarget() === 'package'
  const isShellOnly = () => !isPackage() && isShellOnlyUpdate(updateApp())
  // 本地有过校验通过的包，但已尝试过直接安装（packageReadyInstallTs 非 0）
  // 时不能再显示「无需重新下载」——上一版因为启动器读不到包就是这样循环的。
  const ready = () =>
    isPackage() && updatePackageReady() && preferences().packageReadyInstallTs === 0
  const resumed = () => {
    // shell-only 更新（代码已最新、仅外壳旧）不是「没装完的更新」，
    // 即使 pending 标记还没清也不能显示这个误导提示。
    if (isShellOnly()) return false
    const pending = preferences().pendingUpdateVersion
    return !ready() && pending !== '' && pending === version()
  }
  const version = () =>
    isPackage() ? (updatePackage()?.version ?? '') : (updateApp()?.version ?? '')
  const notes = () =>
    latestVersionNotes(isPackage() ? updatePackage()?.notes : updateApp()?.notes, version())
  const title = () =>
    isPackage()
      ? t('update.promptPackageTitle', { version: version() })
      : isShellOnly()
        ? t('update.promptShellTitle', { version: version() })
        : t('update.promptTitle', { version: version() })
  const height = () => Math.min(420, Math.max(320, windowSize().height - 120))

  return (
    <Dialog
      open={updatePromptOpen()}
      class={MODAL_CLASS}
      backdropClass={MODAL_BACKDROP_CLASS}
      closeOnBackdropPress={false}
      onCancel={closeUpdatePrompt}
      onOpenChange={(event) => {
        if (!event.open) closeUpdatePrompt()
      }}
      accessibilityLabel={title()}
      style={{ width: 520, maxWidth: '92%', height: height() }}
    >
      <ModalFrame
        class="flex h-full flex-col overflow-hidden rounded-xl border border-border shadow-xl"
        maxHeight={height()}
      >
        <View class="flex-row items-start gap-3 border-b border-border px-5 py-3">
          <View class="h-7 w-7 items-center justify-center rounded-lg bg-primary">
            <Icon name="download" size={15} color={token('primary-foreground')} />
          </View>
          <View class="flex-1 gap-0.5">
            <Text class="text-sm font-semibold text-foreground">{title()}</Text>
            <Text class="text-[11px] text-muted-foreground">{t('update.notesTitle')}</Text>
          </View>
          <SoftButton
            icon="close"
            accessibilityLabel={t('common.close')}
            tooltip={t('common.close')}
            testID="update-prompt-close"
            onPress={closeUpdatePrompt}
          />
        </View>

        <Scroll class="min-h-0 flex-1" style={{ height: height() - 148 }} contentClass="p-4">
          <If when={isShellOnly()}>
            <View class="mb-2 flex-row items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
              <Icon name="info" size={13} color={token('muted-foreground')} />
              <Text class="flex-1 text-[11px] text-foreground">{t('update.shellHint')}</Text>
            </View>
          </If>
          <If when={(ready() || resumed()) && !isShellOnly()}>
            <View class="mb-2 flex-row items-center gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2">
              <Icon name="download" size={13} color={token('primary')} />
              <Text class="flex-1 text-[11px] text-foreground">
                {ready() ? t('update.readyHint') : t('update.pendingResume')}
              </Text>
            </View>
          </If>
          <View class="rounded-lg border border-border bg-background p-3">
            <If when={notes()}>
              {(value) => (
                <TextView
                  markdown={value()}
                  selectable
                  links="open"
                  class="text-xs text-foreground"
                  classes={{
                    heading1: 'text-sm font-semibold',
                    heading2: 'text-xs font-semibold',
                    heading3: 'text-xs font-semibold',
                    code: 'font-mono bg-muted',
                    link: 'text-primary underline',
                  }}
                />
              )}
            </If>
            <If when={!notes()}>
              <Text class="text-xs text-muted-foreground">{t('update.noNotes')}</Text>
            </If>
          </View>
        </Scroll>

        <View class="flex-row items-center gap-2 border-t border-border px-5 py-3">
          <View class="flex-1" />
          <SoftButton label={t('common.cancel')} onPress={closeUpdatePrompt} />
          <SoftButton
            label={ready() ? t('update.installReady') : t('update.updateNow')}
            icon="download"
            tone="primary"
            testID="update-prompt-confirm"
            onPress={() => void startUpdate()}
          />
        </View>
      </ModalFrame>
    </Dialog>
  )
}
