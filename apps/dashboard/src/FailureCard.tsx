import React from 'react'
import { Image, Platform, Pressable, View } from 'react-native'
import { Text } from './Typography'
import { dashboardPresentation, type DashboardPresentation } from '../../../shared/dashboard-presentation'
import type { Failure } from './host'

/** A document that could not be read: what failed, why, and Try again, under the illustration the host names. The web page is on the API's origin, so the illustration keeps its own path there.
 * A page the reader may not open has nothing to try again: it says so, with only the way back. */
export function FailureCard({ failure, ink, origin, testID }: { failure: Omit<Failure, 'retry' | 'retry_label'> & { retry?(): void; retry_label?: string }; ink: DashboardPresentation['light']; origin: string; testID?: string }) {
  return <View testID={testID} accessibilityRole="alert" style={{ width: '100%', maxWidth: 576, padding: dashboardPresentation.card_padding, borderRadius: dashboardPresentation.corner_radius, backgroundColor: ink.card, borderWidth: 1, borderColor: ink.border }}>
    <Image accessibilityIgnoresInvertColors source={{ uri: Platform.OS === 'web' ? failure.image : new URL(failure.image, origin).href }} resizeMode="contain" style={{ width: 112, height: 112, marginBottom: 16 }} />
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 20, fontFamily: 'Jost', fontWeight: '600' as const }}>{failure.title}</Text>
    {failure.message !== failure.title ? <Text style={{ color: ink.secondary, fontSize: 14, marginTop: 12 }}>{failure.message}</Text> : null}
    {failure.detail ? <Text style={{ color: ink.secondary, fontSize: 12, marginTop: 8 }}>{failure.detail}</Text> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 24 }}>
      {failure.retry ? <Pressable accessibilityRole="button" onPress={failure.retry} style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, backgroundColor: ink.accent }}>
        <Text style={{ color: ink.background, fontWeight: '600' }}>{failure.retry_label}</Text></Pressable> : null}
      {failure.back ? <Pressable accessibilityRole="button" testID="dashboard-failure-back" onPress={failure.back.go} style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{failure.back.label}</Text></Pressable> : null}
    </View>
  </View>
}

/** The one not-found state, for an address with nothing at it and for a page the reader may not open: what happened and the way back, never Try again. */
export function NotFound({ title, detail, back, ink, origin }: { title: string; detail: string; back: { label: string; go(): void }; ink: DashboardPresentation['light']; origin: string }) {
  return <FailureCard testID="dashboard-not-found" ink={ink} origin={origin} failure={{ title, message: detail, image: '/images/empty-states/not-found.webp', back }} />
}
