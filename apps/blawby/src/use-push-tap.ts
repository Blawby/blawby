import { useEffect, useRef, useState } from 'react'
import { Linking, Platform } from 'react-native'
import * as Notifications from 'expo-notifications'
import { resolveDashboardLevels } from '../../../shared/dashboard-route'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { useRootNavigationState } from 'expo-router/build/hooks/useRootNavigationState'
import { followWarmDashboardLink } from '../app/+native-intent'
import { reportExpoError } from './error-report'

function pushData({ content, trigger }: Notifications.NotificationRequest) {
  // Expo puts direct APNs userInfo in the push trigger. Its iOS content.data reads the Expo Push Service's body envelope.
  return Platform.OS === 'ios' && trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload : content.data
}

/** The focused iOS dashboard supplies the reader and business for foreground presentation. */
export function presentWorkspacePush(userId: string, organizationId: string) {
  Notifications.setNotificationHandler({
    async handleNotification({ request }) {
      const data = pushData(request)
      const show = data?.user_id === userId && data.organization_id === organizationId
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false }
    },
    handleError: (_id, error) => { void reportExpoError(error, 'Dashboard screen') },
  })
  return () => Notifications.setNotificationHandler(null)
}

/** Where a tap on a notification goes for the signed-in reader: its dashboard page, or a web page it names; nothing for another reader's. */
export function tapDestination(tap: Notifications.NotificationResponse, userId: string | undefined): { path: string } | { url: string } | undefined {
  if (tap.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return
  const data = pushData(tap.notification.request)
  if (!userId || data?.user_id !== userId) return
  const path = data.path
  if (typeof path === 'string' && path.startsWith('/dashboard/') && resolveDashboardLevels(path).length) return { path }
  if (path === undefined && (data.kind === 'link' || data.kind === 'task') && typeof data.url === 'string') {
    const url = URL.canParse(data.url) ? new URL(data.url) : undefined
    if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return { url: url.href }
  }
}

/**
 * A tap while the reader is in the app follows its destination. A tap that starts the app, or arrives before the app has landed (signed out or
 * still opening), is left as Expo's last response for the landing (app/index.tsx) to follow.
 */
export function usePushTap(userId: string | undefined, ready: boolean) {
  const [response, setResponse] = useState<Notifications.NotificationResponse | null>(null)
  const [defect, setDefect] = useState<Error>()
  const handled = useRef<string | null>(null)
  const navigationKey = useRootNavigationState()?.key
  const pathname = usePathname()
  const landing = pathname === '/' || !userId
  const landed = useRef(!landing)
  landed.current = !landing
  if (defect) throw defect

  useEffect(() => {
    const listener = Notifications.addNotificationResponseReceivedListener(tap => {
      if (landed.current && tap.notification.request.identifier !== handled.current) setResponse(tap)
    })
    return () => listener.remove()
  }, [])

  useEffect(() => {
    if (!ready || !userId || !navigationKey || !response) return
    const { identifier } = response.notification.request
    if (handled.current === identifier) return
    const destination = tapDestination(response, userId)
    function settle(accepted: boolean) {
      // A dismissed tap must not replay at the next sign-in. A fresh tap on that notification is still eligible.
      if (accepted) handled.current = identifier
      if (Notifications.getLastNotificationResponse()?.notification.request.identifier === identifier) Notifications.clearLastNotificationResponse()
    }
    // A dashboard tap waits for the dashboard if an invitation is in front of it.
    if (destination && 'path' in destination) {
      const opened = followWarmDashboardLink(destination.path)
      if (!opened) return
      void opened.then(settle).catch(setDefect)
    } else {
      settle(true)
      if (destination && 'url' in destination) void Linking.openURL(destination.url).catch(setDefect)
    }
    setResponse(current => current === response ? null : current)
  }, [navigationKey, pathname, ready, response, userId])
}
