import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Linking } from 'react-native'
import type { Href } from 'expo-router'
import { Redirect } from 'expo-router/build/link/Redirect'
import { useRoute } from 'expo-router/build/react-navigation/core/useRoute'
import { clearLastNotificationResponse, useLastNotificationResponse } from 'expo-notifications'
import { isUnreachable } from '@blawby/dashboard/host'
import { isDashboardAppPath, resolveDashboardAppTarget, validatedInternalPath } from '../../../shared/auth/return-target'
import { isDashboardPath } from '../../../shared/dashboard-route'
import { WEBSITE_ONBOARDING_EXIT_PATH, WEBSITE_ONBOARDING_PATH } from '../../../shared/onboarding-flow'
import { OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { authClient } from '../src/auth'
import { tapDestination } from '../src/use-push-tap'
import { takeLaunchDashboardPath } from './+native-intent'

/**
 * Open the incoming dashboard link, the tapped notification, or the destination of the signed-in session.
 */
export default function Index() {
  const { params } = useRoute()
  // Read the router's decoded query value so any escapes inside the return path are kept.
  const redirect = validatedInternalPath(params && 'redirect' in params ? params.redirect : undefined)
  const [launchPath] = useState(takeLaunchDashboardPath)
  const linked = redirect && isDashboardAppPath(redirect) ? redirect : launchPath
  return <Landing key={linked} linked={linked} />
}

function Landing({ linked }: { linked: string | undefined }) {
  const userId = authClient.useSession().data?.user.id
  const appPath = linked && isDashboardAppPath(linked) ? linked : undefined
  const response = useLastNotificationResponse()
  // The tapped notification's page, once its response has been read: '' when there was none to follow.
  const [tapped, setTapped] = useState<string>()
  const [session, setSession] = useState<string>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  async function load() {
    setFailure(undefined)
    try {
      const value = await api('/api/post-login?format=json') as { destination?: unknown } | null
      if (typeof value?.destination !== 'string' || !isDashboardPath(value.destination)) throw new Error('Invalid post-login destination')
      setSession(value.destination)
    } catch (cause) {
      setFailure({ cause })
    }
  }
  useEffect(() => {
    if (!linked || appPath) void load()
  }, [])
  // What the landing follows is followed once: a later return here opens where the session belongs.
  useEffect(() => {
    if (linked || response === undefined || (response === null && tapped !== undefined)) return
    const target = response ? tapDestination(response, userId) : undefined
    if (response) clearLastNotificationResponse()
    if (target && 'url' in target) void Linking.openURL(target.url).catch((cause: unknown) => setFailure({ cause }))
    setTapped(target && 'path' in target ? target.path : tapped ?? '')
  }, [response])
  const destination = appPath ? session && appLinkDestination(session, appPath) : linked ?? (tapped === undefined ? undefined : tapped || session)
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) throw failure.cause
  return destination ? <Redirect href={destination as Href} /> : <ActivityIndicator />
}

function appLinkDestination(destination: string, path: string) {
  if (destination === '/dashboard/select-organization') {
    // Keep escapes inside the redirect through the chooser's extra query decode.
    return destination + '?' + new URLSearchParams({ redirect: encodeURI(path) })
  }
  if (destination === WEBSITE_ONBOARDING_PATH || destination === WEBSITE_ONBOARDING_EXIT_PATH) return destination
  return resolveDashboardAppTarget(destination, path)
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
