import type { NotificationSheet } from '~/shared/today-screen'
import type { NotificationControl } from '~/shared/device-notifications'
import { dashboardButton, dashboardPresentation } from '~/shared/dashboard-presentation'
import type { WebPushEnv } from './web-push'
import type { ApnsEnv } from './apns'
import type { FcmEnv } from './fcm'
import { platformText } from '~/shared/platform-locales'

export function deviceNotificationStates(locale: string): NotificationSheet['states'] {
  const text = (key: string) => platformText(locale, 'cms_metadata.device_notifications.' + key)
  const enable = { kind: 'enable', label: platformText(locale, 'cms.turn_on_notifications') } as const
  const disable = { kind: 'disable', label: text('disable') } as const
  return {
    checking: { detail: text('checking'), actions: [] },
    enabling: { detail: text('enabling'), actions: [], show_in_offer: true, show_offer_detail: true },
    disabling: { detail: text('disabling'), actions: [] },
    off: { detail: text('off'), actions: [enable], show_in_offer: true },
    on: { detail: text('on'), actions: [disable] },
    permission_denied: {
      detail: text('denied'),
      actions: [{ kind: 'open_system_settings', label: text('settings') }, disable],
    },
    requires_home_screen: {
      detail: text('home'),
      actions: [], show_in_offer: true, show_offer_detail: true,
    },
    unsupported: { detail: text('unsupported'), actions: [] },
    unavailable: { detail: text('unavailable'), actions: [] },
    check_failed: { detail: text('check_failed'), actions: [{ kind: 'retry_check', label: platformText(locale, 'cms.retry') }], show_in_offer: true, show_offer_detail: true },
    enable_failed: { detail: text('enable_failed'), actions: [{ kind: 'retry_enable', label: platformText(locale, 'cms.retry') }], show_in_offer: true, show_offer_detail: true },
    disable_failed: { detail: text('disable_failed'), actions: [{ kind: 'retry_disable', label: platformText(locale, 'cms.retry') }] },
  }
}

export function configuredNotificationPlatforms(env: WebPushEnv & ApnsEnv & FcmEnv): NotificationSheet['platforms'] {
  return {
    web: Boolean(env.NUXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() && env.VAPID_PRIVATE_KEY?.trim()),
    ios: [env.APNS_KEY_ID, env.APNS_TEAM_ID, env.APNS_BUNDLE_ID, env.APNS_PRIVATE_KEY].every(value => Boolean(value?.trim())),
    android: Boolean(env.FCM_SERVICE_ACCOUNT?.trim()),
  }
}

/** The account settings row for this device: the same states the Today sheet offers. */
export function deviceNotificationControl(locale: string): NotificationControl {
  return {
    title: platformText(locale, 'cms_metadata.device_notifications.title'),
    presentation: dashboardPresentation, button: dashboardButton, max_width: 576,
    states: deviceNotificationStates(locale),
  }
}
