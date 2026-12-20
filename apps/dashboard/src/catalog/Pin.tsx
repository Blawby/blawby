import { ReadFailure } from '../ReadFailure'
import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { Camera, Map } from '@maplibre/maplibre-react-native'
import { alpha, useMessage } from './ink'
import { AREA_RADIUS, readPin, findTown, startingView, writePin, type PinProps } from './pinShared'

/** The place a home sits: the map moves under a fixed marker, and where it stops is the pin. */
export function PinControl({ field, value, setValue, draft, disabled, ink }: PinProps) {
  const say = useMessage()
  const config = field.pin!
  const [view, setView] = useState<{ center?: [number, number]; zoom: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [suggestion, setSuggestion] = useState<string>('')
  const [failure, setFailure] = useState('')
  const start = startingView(field, value, draft)
  const selectedCenter = draft[config.center_key ?? '']
  // The map follows a pin set from outside it (the saved pin a document refresh brings), never one it wrote itself as the reader moved it.
  const written = useRef('')
  const followed = useRef(value)
  if (value !== followed.current && value !== written.current) followed.current = value
  const placed = followed.current
  const write = (pin: string) => { written.current = pin; setValue(pin) }
  useEffect(() => {
    let live = true
    setSuggestion(start.pin ? writePin(start.pin.latitude, start.pin.longitude) : '')
    if (start.pin) { setView({ center: [start.pin.longitude, start.pin.latitude], zoom: start.zoom }); return }
    setFailure('')
    setView({ zoom: 2 })
    findTown(start.town.city, start.town.region, start.town.country)
      .then(town => { if (live && town) { setSuggestion(writePin(town[1], town[0])); setView({ center: town, zoom: 13 }) } })
      .catch((cause: unknown) => { if (live) setFailure(say(cause, 'read', config.lookup_failed_label)) })
    return () => { live = false }
  }, [attempt, selectedCenter, start.approximate, placed])
  return <View style={{ gap: 8 }}>
    {config.address_keys ? <Text style={{ color: ink.text }}>{config.address_keys.map(key => draft[key]).filter(Boolean).join(', ')}</Text> : null}
    {config.instruction ? <Text style={{ color: ink.secondary }}>{config.instruction}</Text> : null}<View accessibilityLabel={config.interactive ? config.move_label : field.label} style={{ height: config.interactive ? 400 : 240, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: ink.border }}>
    {/* A map the reader cannot move takes no touches: a tap goes to what holds it, and Retry over it stays a button. */}
    {view ? <View style={{ flex: 1 }} pointerEvents={config.interactive ? 'auto' : 'none'}><Map style={{ flex: 1 }} mapStyle={config.style_url} dragPan={config.interactive} touchZoom={config.interactive} doubleTapZoom={config.interactive} doubleTapHoldZoom={config.interactive} touchRotate={false} touchPitch={false}
      onRegionDidChange={event => {
        const { userInteraction, center, zoom } = event.nativeEvent
        if (!disabled && config.interactive && userInteraction && zoom >= 10) {
          const moved = writePin(center[1]!, center[0]!)
          setSuggestion('')
          write(readPin(moved) ? moved : '')
        }
      }}>
      <Camera key={JSON.stringify(view)} initialViewState={view} />
    </Map></View> : failure ? null : <ActivityIndicator style={{ flex: 1 }} />}
    {view && (value || suggestion) ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
      {start.approximate ? <View testID="map-area" style={{ width: AREA_RADIUS * 2, height: AREA_RADIUS * 2, borderRadius: AREA_RADIUS, borderWidth: 1, borderColor: ink.accent, backgroundColor: alpha(ink.accent, 0.15) }} />
        : <View testID="map-pin" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: ink.shadow, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.on_scrim }}>⌂</Text></View>}
    </View> : null}
    {failure ? <View style={{ padding: 12 }}><ReadFailure message={failure} retry={() => setAttempt(count => count + 1)} color={ink.accent} /></View> : null}
  </View>
    {view && suggestion && config.confirm_label && !value ? <Pressable accessibilityRole="button" disabled={disabled}
      onPress={() => write(suggestion)} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, textAlign: 'center', textDecorationLine: 'underline' }}>{config.confirm_label}</Text>
    </Pressable> : null}
  </View>
}
