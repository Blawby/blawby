import { useEffect, useRef, useState } from 'react'
import { Alert, Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { router, useRootNavigationState, type Href } from 'expo-router'
import { api } from './api'
import { apiBaseUrl, authClient } from './auth'
import { pushDestination, type PushWorkspace } from './push-destination'

export function usePushTap(userId: string | undefined, sessionId: string | undefined, ready: boolean) {
  const [response, setResponse] = useState<Notifications.NotificationResponse | null>(null)
  const handled = useRef<string | null>(null)
  const navigationKey = useRootNavigationState()?.key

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
    if (!ready || !userId || !sessionId || !navigationKey || !response) return
    const { identifier, content, trigger } = response.notification.request
    if (handled.current === identifier) return
    const request = new AbortController()
    const current = () => !request.signal.aborted && authClient.$store.atoms.session.get()?.data?.session.id === sessionId
    const finish = () => {
      handled.current = identifier
      if (Notifications.getLastNotificationResponse()?.notification.request.identifier === identifier) {
        Notifications.clearLastNotificationResponse()
      }
    }
    const open = async () => {
      try {
        // Expo puts direct APNs userInfo in the push trigger. Its iOS content.data reads the Expo Push Service's body envelope.
        const apns = trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload : undefined
        const data = Platform.OS === 'ios' ? apns : content.data
        if (!data) throw new Error('The notification has no destination data.')
        const { organizations } = await api('/api/account/organizations', 'GET', undefined, request.signal) as { organizations: PushWorkspace[] }
        if (!current()) return
        const path = pushDestination(data, userId, organizations, apiBaseUrl)
        finish()
        router.navigate(path as Href)
      } catch (error) {
        if (!current()) return
        finish()
        Alert.alert('Blawby', error instanceof Error ? error.message : String(error))
      }
    }
    void open()
    return () => request.abort()
  }, [navigationKey, ready, response, sessionId, userId])
}
