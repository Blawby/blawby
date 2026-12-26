import React, { useCallback, useEffect, useState } from 'react'
import { Redirect } from 'expo-router/build/link/Redirect'
import type { Href } from 'expo-router'
import { ActivityIndicator, Platform } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { isUnreachable, message } from '@blawby/dashboard/host'
import { invitationScreenSchema, isTeamNotificationReference, type InvitationScreen } from '../../../shared/auth/invitation'
import { appWords, OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { validInvitationId } from './+native-intent'
import { InvitationSignIn } from './sign-in'

export default function Invitation() {
  const { id, delivery_ref } = useLocalSearchParams()
  if (Platform.OS === 'web') return null
  const invitationId = validInvitationId(id) ? id : undefined
  const deliveryRef = isTeamNotificationReference(delivery_ref) ? delivery_ref : undefined
  return <InvitationLink key={deliveryRef ? `delivery:${deliveryRef}` : invitationId} id={invitationId} deliveryRef={deliveryRef} />
}

function InvitationLink({ id, deliveryRef }: { id?: string; deliveryRef?: string }) {
  const [screen, setScreen] = useState<InvitationScreen>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  const read = useCallback(async () => invitationScreenSchema.parse(await api(
    deliveryRef ? '/api/account/invitation?delivery_ref=' + deliveryRef : id ? '/api/account/invitation?id=' + encodeURIComponent(id) : '/api/account/invitation',
  )), [id, deliveryRef])
  const load = useCallback(() => {
    setFailure(undefined)
    void read().then(setScreen, (cause: unknown) => setFailure({ cause }))
  }, [read])
  useEffect(load, [load])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) return <Text accessibilityRole="alert">{message(failure.cause, appWords().unreachable)}</Text>
  if (!screen) return <ActivityIndicator />
  if (screen.return_to) return <Redirect href={screen.return_to as Href} />
  return id || deliveryRef ? <InvitationSignIn id={id} deliveryRef={deliveryRef} screen={screen} refresh={async () => setScreen(await read())} /> : <Text accessibilityRole="header">{screen.title}</Text>
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
