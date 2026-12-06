import React from 'react'
import { useColorScheme } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Dashboard } from '@blawby/dashboard/native'
import type { DashboardHost, DashboardProps } from '@blawby/dashboard/host'

/** One shared dashboard screen, drawn from the server's document at `documentPath`. */
export function Screen({ host, screen, documentPath, route, initialDocument }: Pick<DashboardProps, 'screen' | 'documentPath' | 'route' | 'initialDocument'> & { host: DashboardHost }) {
  const scheme = useColorScheme()
  return <SafeAreaView style={{ flex: 1 }} edges={['top']}>
    <Dashboard screen={screen} documentPath={documentPath} host={host} route={route} initialDocument={initialDocument} colorScheme={scheme === 'dark' ? 'dark' : 'light'} />
  </SafeAreaView>
}
