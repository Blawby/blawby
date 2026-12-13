import React, { useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { Camera, Map } from '@maplibre/maplibre-react-native'
import { message, useUnreachable } from './ink'
import { findTown, startingView, writePin, type PinProps } from './pinShared'

/** The place a home sits: the map moves under a fixed marker, and where it stops is the pin. */
export function PinControl({ field, value, setValue, draft, ink }: PinProps) {
  const unreachable = useUnreachable()
  const config = field.pin!
  const [view, setView] = useState<{ center: [number, number]; zoom: number } | null>(null)
  const [failure, setFailure] = useState('')
  const start = startingView(field, value, draft)
  useEffect(() => {
    let live = true
    if (start.pin) { setView({ center: [start.pin.longitude, start.pin.latitude], zoom: start.approximate ? 12 : 16 }); return }
    findTown(start.town.city, start.town.region, start.town.country, config.lookup_failed_label)
      .then(town => { if (live) setView(town ? { center: town, zoom: 13 } : { center: [0, 20], zoom: 2 }) })
      .catch((cause: unknown) => { if (live) { setFailure(message(cause, unreachable)); setView({ center: [0, 20], zoom: 2 }) } })
    return () => { live = false }
  }, [])
  return <View accessibilityLabel={config.interactive ? config.move_label : field.label} style={{ height: config.interactive ? 400 : 240, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: ink.border }}>
    {view ? <Map style={{ flex: 1 }} mapStyle={config.style_url} dragPan={config.interactive} touchRotate={false} touchPitch={false}
      onRegionDidChange={event => {
        const { userInteraction, center, zoom } = event.nativeEvent
        if (config.interactive && userInteraction && zoom >= 10) setValue(writePin(center[1]!, center[0]!))
      }}>
      <Camera initialViewState={view} />
    </Map> : <ActivityIndicator style={{ flex: 1 }} />}
    {view ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
      {start.approximate ? <View style={{ width: 112, height: 112, borderRadius: 56, borderWidth: 1, borderColor: ink.accent, backgroundColor: ink.accent + '26' }} />
        : <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: ink.shadow, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.on_scrim }}>⌂</Text></View>}
    </View> : null}
    {failure ? <Text accessibilityRole="alert" style={{ position: 'absolute', left: 12, right: 12, bottom: 12, padding: 8, borderRadius: 8, backgroundColor: ink.background, color: ink.text }}>{config.failed_label}</Text> : null}
  </View>
}
