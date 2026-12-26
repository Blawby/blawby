import React, { useCallback, useEffect, useState } from 'react'
import { Redirect } from 'expo-router/build/link/Redirect'
import type { Href } from 'expo-router'
import { ActivityIndicator, Platform } from 'react-native'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { isUnreachable, message } from '@blawby/dashboard/host'
import { invitationScreenSchema, isTeamNotificationReference, type InvitationScreen } from '../../../shared/auth/invitation'
import { appWords, InvitationUnavailableScreen, OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { validInvitationId } from './+native-intent'
import { InvitationSignIn } from './sign-in'

export default function Invitation() {
  const { id, delivery_ref } = useLocalSearchParams()
  if (Platform.OS === 'web') return null
  if (validInvitationId(id) && delivery_ref === undefined) return <InvitationLink key={id} id={id} />
  if (isTeamNotificationReference(delivery_ref) && id === undefined) return <InvitationLink key={`delivery:${delivery_ref}`} deliveryRef={delivery_ref} />
  return <InvitationUnavailableScreen title={appWords().invitationUnavailable} />
}

function InvitationLink({ id, deliveryRef }: { id: string; deliveryRef?: never } | { id?: never; deliveryRef: string }) {
  const [screen, setScreen] = useState<InvitationScreen>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  const read = useCallback(async () => invitationScreenSchema.parse(await api(
    id !== undefined ? '/api/account/invitation?id=' + encodeURIComponent(id) : '/api/account/invitation?delivery_ref=' + deliveryRef,
  )), [id, deliveryRef])
  const load = useCallback(() => {
    setFailure(undefined)
    void read().then(setScreen, (cause: unknown) => setFailure({ cause }))
  }, [read])
  useEffect(load, [load])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) return <InvitationUnavailableScreen title={message(failure.cause, appWords().unreachable)} />
  if (!screen) return <ActivityIndicator />
  if (screen.return_to) return <Redirect href={screen.return_to as Href} />
  if (!screen.verification && !screen.joined) return <InvitationUnavailableScreen title={screen.title} />
  return <InvitationSignIn id={id} deliveryRef={deliveryRef} screen={screen} refresh={async () => setScreen(await read())} />
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
