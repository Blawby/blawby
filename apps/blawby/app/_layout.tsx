import React from 'react'
import { ActivityIndicator, Text } from 'react-native'
import { Stack } from 'expo-router'
import { useFonts } from 'expo-font'
import { Jost_600SemiBold } from '@expo-google-fonts/jost/600SemiBold'
import { Jost_700Bold } from '@expo-google-fonts/jost/700Bold'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { authClient } from '../src/auth'

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useFonts({
    'Jost-600': Jost_600SemiBold, 'Jost-700': Jost_700Bold,
    'Poppins-400': Poppins_400Regular, 'Poppins-600': Poppins_600SemiBold,
  })
  if (fontError) return <Text accessibilityRole="alert">{fontError.message}</Text>
  if (session.error) return <Text accessibilityRole="alert">{session.error.message}</Text>
  if (!fontsReady || session.isPending) return <ActivityIndicator />
  const signedIn = Boolean(session.data)
  return <Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard/[...path]" />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
    <Stack.Screen name="accept-invitation/[invitation_id]" />
  </Stack>
}
