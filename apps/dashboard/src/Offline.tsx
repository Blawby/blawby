import React, { useEffect } from 'react'
import { Pressable, Text, View, type ImageSourcePropType } from 'react-native'
import { EmptyPanel } from './catalog/Chrome'
import type { CatalogInk } from './catalog/ink'
import { fontStyle } from './fonts'
import type { DashboardHost } from './host'

export function OfflineBanner({ status, ink }: { status: string; ink: CatalogInk }) {
  return <View testID="dashboard-offline" accessibilityRole="alert" style={{ minHeight: 40, alignItems: 'center', justifyContent: 'center', padding: 8, backgroundColor: ink.text }}>
    <Text style={{ color: ink.background, fontSize: 14, lineHeight: 20, ...fontStyle('Poppins', 600) }}>{status}</Text>
  </View>
}

export function Offline({ title, detail, image, ink, retryLabel, retry, connectivity }: {
  title: string; detail: string; image: string | ImageSourcePropType; ink: CatalogInk; retryLabel: string; retry?(): void; connectivity?: DashboardHost['connectivity']
}) {
  useEffect(() => {
    let disconnected = false
    return connectivity?.subscribe(online => {
      if (online && disconnected) {
        disconnected = false
        retry?.()
      } else if (!online) disconnected = true
    })
  }, [connectivity, retry])
  return <View testID="dashboard-offline-state" style={{ flex: 1, gap: 16, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
    <EmptyPanel title={title} detail={detail} illustration={image} ink={ink} />
    {retry ? <Pressable accessibilityRole="button" onPress={() => retry()} style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, backgroundColor: ink.text }}>
      <Text style={{ color: ink.background, fontWeight: '600' }}>{retryLabel}</Text>
    </Pressable> : null}
  </View>
}
