import { useEffect, useRef, useState } from 'react'
import { Linking, Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { resolveDashboardLevels } from '../../../shared/dashboard-route'
import type { Href } from 'expo-router'
import { router } from 'expo-router/build/imperative-api'
import { useRootNavigationState } from 'expo-router/build/hooks/useRootNavigationState'

/** A tap follows the intended recipient's dashboard route or external destination. */
export function usePushTap(userId: string | undefined, ready: boolean) {
  const [response, setResponse] = useState<Notifications.NotificationResponse | null>(null)
  const [defect, setDefect] = useState<Error>()
  const handled = useRef<string | null>(null)
  const navigationKey = useRootNavigationState()?.key
  if (defect) throw defect

  useEffect(() => {
    const receive = (tap: Notifications.NotificationResponse) => {
      if (tap.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER && tap.notification.request.identifier !== handled.current) {
        setResponse(tap)
      }
    }
    const listener = Notifications.addNotificationResponseReceivedListener(receive)
    const initial = Notifications.getLastNotificationResponse()
    if (initial) receive(initial)
    return () => listener.remove()
  }, [])

  useEffect(() => {
    if (!ready || !userId || !navigationKey || !response) return
    const { identifier, content, trigger } = response.notification.request
    if (handled.current === identifier) return
    handled.current = identifier
    if (Notifications.getLastNotificationResponse()?.notification.request.identifier === identifier) Notifications.clearLastNotificationResponse()
    // Expo puts direct APNs userInfo in the push trigger. Its iOS content.data reads the Expo Push Service's body envelope.
    const data = Platform.OS === 'ios' && trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload : content.data
    if (data?.user_id !== userId) return
    const path = data.path
    if (typeof path === 'string' && path.startsWith('/dashboard/') && resolveDashboardLevels(path).length) {
      router.navigate(path as Href)
    } else if (path === undefined && (data.kind === 'link' || data.kind === 'task') && typeof data.url === 'string') {
      const url = URL.canParse(data.url) ? new URL(data.url) : undefined
      if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) void Linking.openURL(url.href).catch(setDefect)
    }
  }, [navigationKey, ready, response, userId])
}
