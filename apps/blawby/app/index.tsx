import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Linking, Platform } from 'react-native'
import type { Href } from 'expo-router'
import { Redirect } from 'expo-router/build/link/Redirect'
import { clearInitialURL, getLinkingURL } from 'expo-linking'
import { clearLastNotificationResponse, useLastNotificationResponse } from 'expo-notifications'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { authClient } from '../src/auth'
import { tapDestination } from '../src/use-push-tap'
import { useInitialWorkspaces } from '../src/workspace'
import { linkedDashboardPath } from './+native-intent'

/**
 * Where the app lands, after sign-in when nobody was signed in: the dashboard page of the link that started it, else of the notification
 * tapped to start or reach it, else where the signed-in session belongs, as the website's sign-in does: the business that is Better Auth's
 * active organization on the session, which is the one the person was last in, or what the post-login route answers for a session with none.
 */
export default function Index() {
  const { data } = authClient.useSession()
  const userId = data?.user.id
  // Links that reach the running app are cleared as the router takes them (app/+native-intent.ts), so this is only the link that started it.
  const [linked] = useState(() => linkedDashboardPath(getLinkingURL()))
  const response = useLastNotificationResponse()
  // The tapped notification's page, once its response has been read: '' when there was none to follow.
  const [tapped, setTapped] = useState<string>()
  const [session, setSession] = useState<string>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  // An ordinary signed-in launch needs the workspace list whichever dashboard page opens.
  useInitialWorkspaces(Platform.OS !== 'web' && !linked && response === null && tapped === undefined ? data?.session.id : undefined)
  function load() {
    setFailure(undefined)
    api('/api/post-login?format=json').then(value => setSession((value as { destination: string }).destination), (cause: unknown) => setFailure({ cause }))
  }
  useEffect(() => {
    if (linked) clearInitialURL()
    else load()
  }, [])
  // What the landing follows is followed once: a later return here opens where the session belongs.
  useEffect(() => {
    if (linked || response === undefined || (response === null && tapped !== undefined)) return
    const target = response ? tapDestination(response, userId) : undefined
    if (response) clearLastNotificationResponse()
    if (target && 'url' in target) void Linking.openURL(target.url).catch((cause: unknown) => setFailure({ cause }))
    setTapped(target && 'path' in target ? target.path : tapped ?? '')
  }, [response])
  const destination = linked ?? (tapped === undefined ? undefined : tapped || session)
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) throw failure.cause
  return destination ? <Redirect href={destination as Href} /> : <ActivityIndicator />
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
