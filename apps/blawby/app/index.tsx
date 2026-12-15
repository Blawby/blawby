import React, { useEffect, useState } from 'react'
import { ActivityIndicator } from 'react-native'
import type { Href } from 'expo-router'
import { Redirect } from 'expo-router/build/link/Redirect'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'

/**
 * The app opens where the signed-in session belongs, as the website's sign-in does: the business that is Better Auth's active organization on
 * the session, which is the one the person was last in, or what the post-login route answers for a session with none.
 */
export default function Index() {
  const [destination, setDestination] = useState<string>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  function load() {
    setFailure(undefined)
    api('/api/post-login?format=json').then(value => setDestination((value as { destination: string }).destination), (cause: unknown) => setFailure({ cause }))
  }
  useEffect(load, [])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) throw failure.cause
  return destination ? <Redirect href={destination as Href} /> : <ActivityIndicator />
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
