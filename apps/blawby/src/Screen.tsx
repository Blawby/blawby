import React, { useMemo } from 'react'
import { useColorScheme } from 'react-native'
import { useRouter } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Dashboard } from '@blawby/dashboard/native'
import type { DashboardProps } from '@blawby/dashboard/host'
import { createHost } from './host'

/** One shared dashboard screen, drawn from the server's document at `documentPath`. */
export function Screen({ screen, documentPath, route }: Pick<DashboardProps, 'screen' | 'documentPath' | 'route'>) {
  const router = useRouter()
  const host = useMemo(() => createHost(router), [router])
  const scheme = useColorScheme()
  return <SafeAreaView style={{ flex: 1 }} edges={['top']}>
    <Dashboard screen={screen} documentPath={documentPath} host={host} route={route} colorScheme={scheme === 'dark' ? 'dark' : 'light'} />
  </SafeAreaView>
}
