import { Overlay, Text, token, View } from 'nsh'
import { Progress } from 'nsh/base'
import { t } from 'nsh/i18n'

import { iconPackDownloadProgress } from '../lib/icon-packs'

import { Icon } from './Icon'

/** 底部悬浮的图标包下载进度条：样式与 UpdateProgressHost 一致，整条穿透点击，
 *  下载期间不影响任何操作。多个包同时下载聚合为一条，进度取各包平均值；
 *  总量未知走不确定进度条。 */
export function IconPackProgressHost() {
  return (
    <If when={iconPackDownloadProgress()}>
      {(download) => (
        <Overlay
          style={{
            left: 0,
            right: 0,
            bottom: 16,
            alignItems: 'center',
            pointerEvents: 'box-none',
          }}
        >
          <View
            role="progressbar"
            style={{ pointerEvents: 'none' }}
            class="w-[90%] max-w-[460px] flex-row items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 shadow-lg"
          >
            <Icon name="download" size={15} color={token('foreground')} />
            <View class="min-w-0 flex-1 gap-1">
              <View class="flex-row items-center justify-between gap-2">
                <Text
                  class="min-w-0 flex-1 text-[11px] font-medium text-foreground"
                  style={{ numberOfLines: 1 }}
                >
                  {t('iconPack.downloadingBar', {
                    names: download()
                      .labelKeys.map((key) => t(key))
                      .join('、'),
                  })}
                </Text>
                <Text class="shrink-0 text-[11px] text-muted-foreground">
                  {t('iconPack.downloading')}
                </Text>
              </View>
              <Progress
                value={download().progress < 0 ? 0 : download().progress}
                indeterminate={download().progress < 0}
                accessibilityLabel={t('iconPack.downloading')}
                class="w-full"
                trackClass="h-1.5 w-full rounded-full bg-muted"
                indicatorClass="h-1.5 rounded-full bg-primary"
              />
            </View>
            <If when={download().progress >= 0}>
              <Text class="w-9 shrink-0 text-right text-[11px] text-muted-foreground">
                {`${download().progress}%`}
              </Text>
            </If>
          </View>
        </Overlay>
      )}
    </If>
  )
}
