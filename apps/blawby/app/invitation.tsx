import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Platform, Text } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { message } from '@blawby/dashboard/host'
import { catalogScreenDocumentSchema } from '../../../shared/catalog-screen'
import { api } from '../src/api'
import { authClient } from '../src/auth'
import { invalidateWorkspaceRead } from '../src/workspace'
import { nativeInvitationRoute, validInvitationId } from './+native-intent'
import SignIn from './sign-in'

const native = Platform.OS !== 'web'

function ChooseInvitation() {
  const [title, setTitle] = useState<string>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  useEffect(() => {
    api('/api/account/invitation').then(value => setTitle(catalogScreenDocumentSchema.parse(value).title))
      .catch((cause: unknown) => setFailure({ cause }))
  }, [])
  if (failure) return <Text accessibilityRole="alert">{message(failure.cause, undefined)}</Text>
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
