import { useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { router, useRootNavigationState, type Href } from 'expo-router'

/**
 * A tapped push opens the dashboard route its payload names. The route authorizes the reader as it loads, so the app opens it as it is. A push
 * that names no route is a defect, thrown to the framework's error boundary.
 */
export function usePushTap(ready: boolean) {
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
    if (!ready || !navigationKey || !response) return
    const { identifier, content, trigger } = response.notification.request
    if (handled.current === identifier) return
    handled.current = identifier
    if (Notifications.getLastNotificationResponse()?.notification.request.identifier === identifier) Notifications.clearLastNotificationResponse()
    // Expo puts direct APNs userInfo in the push trigger. Its iOS content.data reads the Expo Push Service's body envelope.
    const data = Platform.OS === 'ios' && trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload : content.data
    const path = data?.path
    if (typeof path !== 'string' || !path.startsWith('/dashboard/')) { setDefect(new Error('A push named no dashboard route')); return }
    router.navigate(path as Href)
  }, [navigationKey, ready, response])
}
