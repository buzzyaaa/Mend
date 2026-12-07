import { Text, View } from 'nsh'
import { t } from 'nsh/i18n'

import { bucketTitle } from '../lib/state'
import { IconButton } from './ui'

/** 顶部标题栏：当前分类标题 + 窄屏下的分类入口。 */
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
      </View>
    </View>
  )
}
