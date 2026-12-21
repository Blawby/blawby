import React, { useEffect, useState } from 'react'
import { ActivityIndicator } from 'react-native'
import type { Href } from 'expo-router'
import { Redirect } from 'expo-router/build/link/Redirect'
import { clearInitialURL, getLinkingURL } from 'expo-linking'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { linkedDashboardPath } from './+native-intent'

/**
 * The app opens at the dashboard page of the link that started it, after sign-in when nobody was signed in. Otherwise it opens where the
 * signed-in session belongs, as the website's sign-in does: the business that is Better Auth's active organization on the session, which is
 * the one the person was last in, or what the post-login route answers for a session with none.
 */
export default function Index() {
  const [linked] = useState(() => linkedDashboardPath(getLinkingURL()))
  const [destination, setDestination] = useState(linked)
  const [failure, setFailure] = useState<{ cause: unknown }>()
  function load() {
    setFailure(undefined)
    api('/api/post-login?format=json').then(value => setDestination((value as { destination: string }).destination), (cause: unknown) => setFailure({ cause }))
  }
  // The link is followed once; a later sign-in opens where that session belongs.
  useEffect(() => linked ? clearInitialURL() : load(), [])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) throw failure.cause
  return destination ? <Redirect href={destination as Href} /> : <ActivityIndicator />
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
