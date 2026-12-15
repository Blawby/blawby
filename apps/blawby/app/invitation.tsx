import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Platform } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { router } from 'expo-router/build/imperative-api'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { isUnreachable, message } from '@blawby/dashboard/host'
import { catalogScreenDocumentSchema } from '../../../shared/catalog-screen'
import { appWords, OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { authClient } from '../src/auth'
import { invalidateWorkspaceRead } from '../src/workspace'
import { nativeInvitationRoute, validInvitationId } from './+native-intent'
import SignIn from './sign-in'

const native = Platform.OS !== 'web'

function ChooseInvitation() {
  const [title, setTitle] = useState<string>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  const load = useCallback(() => {
    setFailure(undefined)
    api('/api/account/invitation').then(value => setTitle(catalogScreenDocumentSchema.parse(value).title))
      .catch((cause: unknown) => setFailure({ cause }))
  }, [])
  useEffect(load, [load])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) return <Text accessibilityRole="alert">{message(failure.cause, appWords().unreachable)}</Text>
  return title ? <Text accessibilityRole="alert">{title}</Text> : <ActivityIndicator />
}

export default function Invitation() {
  const { id } = useLocalSearchParams()
  const signedIn = Boolean(authClient.useSession().data)
  const invitationId = validInvitationId(id) ? id : null

  useEffect(() => {
    if (!native || !signedIn || !invitationId) return
    invalidateWorkspaceRead()
    router.replace({ pathname: '/dashboard/[...path]', params: { path: ['account', 'invitations', invitationId] } })
  }, [invitationId, signedIn])

  if (!native) return null
  if (!invitationId) return <ChooseInvitation />
  if (signedIn) return <ActivityIndicator />
  return <SignIn key={invitationId} callbackURL={nativeInvitationRoute(invitationId)} />
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
