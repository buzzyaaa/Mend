import { Text, View } from 'nsh'
import { t } from 'nsh/i18n'

import { bucketTitle, pasteImportOpen } from '../lib/state'
import { ActionButton, IconButton } from './ui'

/** 顶部标题栏：当前分类标题 + 窄屏下的维护入口。
 *
 *  预设值入口在左侧导航栏，粘贴导入在这里保留图标 + 文字，
 *  宽屏/窄屏都能一眼看出含义。 */
export function AppHeader(props: { compact: () => boolean; onOpenCategories?: () => void }) {
  return (
    <View class="border-b border-border bg-card">
      <View class="h-10 flex-row items-center gap-1.5 px-2.5">
        <If when={props.compact()}>
          <IconButton
            icon="menu"
            label={t('nav.categories')}
            onPress={() => props.onOpenCategories?.()}
          />
        </If>

        <Text class="flex-1 text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
          {bucketTitle()}
        </Text>

        <ActionButton
          icon="upload"
          label={t('pasteImport.open')}
          variant="ghost"
          class="h-7 px-2"
          onPress={() => pasteImportOpen.set(true)}
        />
      </View>
    </View>
  )
}
