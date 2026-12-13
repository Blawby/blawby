import React, { useEffect, useRef } from 'react'
import { Pressable, Text, useColorScheme, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, usePathname, type ErrorBoundaryProps } from 'expo-router'
import { Offline, OfflineBanner } from '@blawby/dashboard/native'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'
export { appWords } from './app-words'
import { appWords } from './app-words'
import { reportExpoError } from './error-report'
import { platform } from './platform'

const useInk = () => dashboardPresentation[useColorScheme() === 'dark' ? 'dark' : 'light']

export function OfflineScreen({ retry }: { retry(): void }) {
  const ink = useInk()
  const { offline, retry: label } = appWords()
  return <SafeAreaView style={{ flex: 1, backgroundColor: ink.background }}>
    <OfflineBanner status={offline.status} ink={ink} />
    {/* Metro bundles this illustration so it is available during a cold offline start. */}
    {/* eslint-disable-next-line @typescript-eslint/no-require-imports */}
    <Offline {...offline} image={require('../../../public/images/empty-states/offline.webp')} ink={ink}
      retryLabel={label} retry={retry} connectivity={platform.connectivity} />
  </SafeAreaView>
}

function StateScreen({ title, detail, label, action, testID }: { title: string; detail?: string; label?: string; action?(): void; testID: string }) {
  const ink = useInk()
  return <View testID={testID} style={{ flex: 1, gap: 16, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: ink.background }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 24, fontWeight: '600', textAlign: 'center' }}>{title}</Text>
    {detail ? <Text style={{ color: ink.secondary, textAlign: 'center' }}>{detail}</Text> : null}
    {label && action ? <Pressable accessibilityRole="button" onPress={action} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}>
      <Text style={{ color: ink.background, fontWeight: '600' }}>{label}</Text>
    </Pressable> : null}
  </View>
}

export function FailureScreen({ error, retry }: ErrorBoundaryProps) {
  const words = appWords()
  const pathname = usePathname()
  const reported = useRef<Error>(undefined)
  useEffect(() => {
    if (reported.current === error) return
    reported.current = error
    void reportExpoError(error, 'Expo Router error boundary', pathname)
  }, [error, pathname])
  return <StateScreen testID="app-failure" title={words.failed} detail={words.detail} label={words.retry} action={() => void retry()} />
}

/** An address naming a business the person isn't in: said plainly, with the way to the businesses they are in. */
export function BusinessUnavailableScreen() {
  const { title, detail, action } = appWords().businessUnavailable
  return <StateScreen testID="dashboard-business-unavailable" title={title} detail={detail} label={action} action={() => router.replace('/dashboard/select-organization')} />
}

export function NotFoundScreen() {
  return <StateScreen testID="dashboard-not-found" title={appWords().notFound} />
}
