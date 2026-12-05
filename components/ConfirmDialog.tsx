import { Text, View } from 'nsh'
import { t } from 'nsh/i18n'
import { Dialog } from 'nsh/base'

import { confirm } from '../lib/state'
import { SoftButton, MODAL_BACKDROP_CLASS, MODAL_CLASS, ModalFrame } from './ui'

export function ConfirmDialog() {
  return (
    <If when={confirm()}>
      {(state) => (
        <Dialog
          open={true}
          role={state().destructive ? 'alertdialog' : 'dialog'}
          animation="fade"
          closeOnBackdropPress={false}
          onCancel={() => {
            const action = confirm()?.onCancel
            confirm.set(null)
            if (action) void action()
          }}
          accessibilityLabel={state().title}
          accessibilityDescription={state().message}
          class={MODAL_CLASS}
          backdropClass={MODAL_BACKDROP_CLASS}
          style={{ width: 420, maxWidth: '90%' }}
        >
          <ModalFrame class="gap-3 rounded-xl border border-border p-4 shadow-xl">
            <View class="gap-1.5">
              <Text class="text-sm font-semibold text-foreground">{state().title}</Text>
              <Text class="text-xs text-muted-foreground">{state().message}</Text>
            </View>
            <View class="flex-row justify-end gap-2">
              <SoftButton
                label={state().cancelLabel ?? t('common.cancel')}
                testID="confirm-cancel"
                onPress={() => {
                  const action = state().onCancel
                  confirm.set(null)
                  if (action) void action()
                }}
              />
              <SoftButton
                label={state().confirmLabel}
                tone={state().destructive ? 'danger' : 'primary'}
                testID="confirm-ok"
                onPress={() => {
                  const action = state().onConfirm
                  confirm.set(null)
                  void action()
                }}
              />
            </View>
          </ModalFrame>
        </Dialog>
      )}
    </If>
  )
}
