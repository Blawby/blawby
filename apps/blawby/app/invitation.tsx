import React, { useEffect } from 'react'
import { ActivityIndicator, Platform, Text } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { authClient } from '../src/auth'
import { invalidateWorkspaceRead } from '../src/workspace'
import { nativeInvitationRoute, validInvitationId } from './+native-intent'
import SignIn from './sign-in'

const native = Platform.OS !== 'web'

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
  if (!invitationId) return <Text accessibilityRole="alert">Choose an invitation</Text>
  if (signedIn) return <ActivityIndicator />
  return <SignIn key={invitationId} callbackURL={nativeInvitationRoute(invitationId)} />
}
