import React, { useEffect } from 'react'
import { ActivityIndicator, Platform, Text } from 'react-native'
import { Slot, Stack } from 'expo-router'
import { FontDisplay, useFonts } from 'expo-font'
import { Jost_600SemiBold } from '@expo-google-fonts/jost/600SemiBold'
import { Jost_700Bold } from '@expo-google-fonts/jost/700Bold'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
import { DashboardScreen } from './dashboard/[...path]'

const web = Platform.OS === 'web'
// A browser shows its own font until the dashboard's arrive, rather than no text.
const font = (asset: number) => web ? { uri: asset, display: FontDisplay.SWAP } : asset

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useFonts({
    'Jost-600': font(Jost_600SemiBold), 'Jost-700': font(Jost_700Bold),
    'Poppins-400': font(Poppins_400Regular), 'Poppins-600': font(Poppins_600SemiBold),
  })
  const signedIn = Boolean(session.data)
  // The browser signs in on Blawby's own sign-in page, which returns to the address it was sent from.
  const signedOut = web && !session.isPending && !session.error && !signedIn
  useEffect(() => {
    if (signedOut) window.location.assign(buildLoginUrl({ redirect: window.location.pathname + window.location.search }))
  }, [signedOut])
  if (fontError) return <Text accessibilityRole="alert">{fontError.message}</Text>
  if (session.error) return <Text accessibilityRole="alert">{session.error.message}</Text>
  // A browser draws with the system font while the dashboard's own load; the apps wait for them.
  if ((!fontsReady && !web) || session.isPending || signedOut) return <ActivityIndicator />
  // The browser keeps its own history and its reader is signed in by now. Its one dashboard screen follows the address, keeping what it has read
  // and drawn; the router beneath records each visit in the browser's history.
  if (web) return <><DashboardScreen /><Slot /></>
  return <Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard/[...path]" />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
  </Stack>
}
