import React, { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Platform } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { isUnreachable, message } from '@blawby/dashboard/host'
import { invitationScreenSchema, type InvitationScreen } from '../../../shared/auth/invitation'
import { appWords, OfflineScreen } from '../src/AppStateScreen'
import { api } from '../src/api'
import { validInvitationId } from './+native-intent'
import { InvitationSignIn } from './sign-in'

export default function Invitation() {
  const { id } = useLocalSearchParams()
  if (Platform.OS === 'web') return null
  const invitationId = validInvitationId(id) ? id : undefined
  return <InvitationLink key={invitationId} id={invitationId} />
}

function InvitationLink({ id }: { id?: string }) {
  const [screen, setScreen] = useState<InvitationScreen>()
  const [failure, setFailure] = useState<{ cause: unknown }>()
  const read = useCallback(async () => invitationScreenSchema.parse(await api(
    id ? '/api/account/invitation?id=' + encodeURIComponent(id) : '/api/account/invitation',
  )), [id])
  const load = useCallback(() => {
    setFailure(undefined)
    void read().then(setScreen, (cause: unknown) => setFailure({ cause }))
  }, [read])
  useEffect(load, [load])
  if (isUnreachable(failure?.cause)) return <OfflineScreen retry={load} />
  if (failure) return <Text accessibilityRole="alert">{message(failure.cause, appWords().unreachable)}</Text>
  if (!screen) return <ActivityIndicator />
  return id ? <InvitationSignIn id={id} screen={screen} refresh={async () => setScreen(await read())} /> : <Text accessibilityRole="header">{screen.title}</Text>
}

export { FailureScreen as ErrorBoundary } from '../src/AppStateScreen'
