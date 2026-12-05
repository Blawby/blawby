import type { MaybeRefOrGetter } from 'vue'
import { authClient } from '~/lib/auth-client'
import type { DeviceNotificationAction, NotificationControl } from '~/shared/device-notifications'

export function useDashboardDeviceNotifications(control: MaybeRefOrGetter<NotificationControl | undefined>) {
  const session = authClient.useSession()
  const { state, status, removable, accountId, decided, dismiss, enable, disable, resume } = usePushSubscription(() => session.value.data?.session)
  const current = computed(() => toValue(control)?.states[status.value])
  const actions = computed(() => current.value?.actions.filter(action => action.kind !== 'open_system_settings'
    && (action.kind !== 'disable' || removable.value)) ?? [])
  const showOffer = computed(() => Boolean(accountId.value && !decided.value && !removable.value && current.value?.show_in_offer))

  function perform(kind: DeviceNotificationAction) {
    if (kind === 'enable' || kind === 'retry_enable') return enable()
    if (kind === 'disable' || kind === 'retry_disable') return disable()
    if (kind === 'retry_check') return resume()
  }

  return { state, accountId, current, actions, showOffer, perform, dismiss }
}
