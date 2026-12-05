import React from 'react'
import { ActivityIndicator, Text } from 'react-native'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { authClient } from '../src/native/auth'

export default function Root() {
  const session = authClient.useSession()
  if (session.isPending) return <ActivityIndicator />
  if (session.error) return <Text accessibilityRole="alert">{session.error.message}</Text>
  const signedIn = Boolean(session.data)
  return <>
    <StatusBar style="auto" />
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={signedIn}><Stack.Screen name="(app)" /></Stack.Protected>
      <Stack.Protected guard={!signedIn}><Stack.Screen name="sign-in" /></Stack.Protected>
    </Stack>
  </>
}
