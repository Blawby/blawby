import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Text, useColorScheme } from 'react-native'
import { useFonts } from 'expo-font'
import { Jost_600SemiBold } from '@expo-google-fonts/jost/600SemiBold'
import { Jost_700Bold } from '@expo-google-fonts/jost/700Bold'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import { Dashboard } from '../Dashboard'
import type { DashboardProps } from '../host'
import { host } from './host'

/** One server document, drawn by the shared renderer with the app's authenticated host. */
export function Page(props: Pick<DashboardProps, 'screen' | 'documentPath'>) {
  const scheme = useColorScheme() ?? undefined
  const [fonts, fontError] = useFonts({
    'Jost-600': Jost_600SemiBold, 'Jost-700': Jost_700Bold, 'Poppins-400': Poppins_400Regular, 'Poppins-600': Poppins_600SemiBold,
  })
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(fonts), [fonts])
  if (fontError) return <Text accessibilityRole="alert">{fontError.message}</Text>
  if (!ready) return <ActivityIndicator />
  return <Dashboard {...props} host={host} colorScheme={scheme} />
}
