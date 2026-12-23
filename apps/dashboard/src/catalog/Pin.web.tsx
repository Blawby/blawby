import { ReadFailure } from '../ReadFailure'
import { Asset } from 'expo-asset'
import type { StyleSpecification, VectorSourceSpecification } from 'maplibre-gl'
import React, { useEffect, useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Text } from '../Typography'
import { alpha, useMessage } from './ink'
import { AREA_RADIUS, readPin, findTown, startingView, writePin, type PinProps } from './pinShared'

// MapLibre GL JS draws its canvas and controls with its own stylesheet, a Metro asset (apps/blawby/metro.config.js) the page links with the first map.
let stylesheet: Promise<void> | undefined
const linkStylesheet = () => stylesheet ??= new Promise((resolve, reject) => {
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: Asset.fromModule(require('maplibre-gl/dist/maplibre-gl.css')).uri })
  link.onload = () => resolve()
  link.onerror = () => { stylesheet = undefined; link.remove(); reject(new Error('The map\'s stylesheet did not load.')) }
  document.head.append(link)
})

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) throw new Error('The map\'s style did not load.')
  return await response.json() as T
}
/**
 * The map's style with the address of its tiles, read beside the library so the first tile is asked for as soon as the library runs. A map nobody moves
 * draws names and roads without the icons, so their sheet is not downloaded before that tile.
 */
async function readStyle(url: string, icons: boolean): Promise<StyleSpecification> {
  const read = await readJson<StyleSpecification>(url)
  const sources = Object.fromEntries(await Promise.all(Object.entries(read.sources).map(async ([name, source]) => {
    if (source.type !== 'vector' || !source.url) return [name, source]
    const { url: tiles, ...rest } = source
    const { minzoom, maxzoom, attribution, bounds, tiles: templates } = await readJson<Partial<VectorSourceSpecification>>(tiles)
    return [name, { ...rest, tiles: templates, ...(minzoom !== undefined && { minzoom }), ...(maxzoom !== undefined && { maxzoom }), ...(bounds && { bounds }), ...(attribution && { attribution }) }]
  }))) as StyleSpecification['sources']
  if (icons) return { ...read, sources }
  const { sprite: _icons, ...plain } = read
  return { ...plain, sources, layers: read.layers.flatMap(layer => {
    if (layer.type !== 'symbol' || !layer.layout?.['icon-image']) return [layer]
    return layer.layout['text-field'] ? [{ ...layer, layout: Object.fromEntries(Object.entries(layer.layout).filter(([name]) => !name.startsWith('icon-'))) }] : []
  }) }
}

/** The place a home sits: the map moves under a fixed marker, and where it stops is the pin. */
export function PinControl({ field, value, setValue, draft, disabled, ink }: PinProps) {
  const say = useMessage()
  const config = field.pin!
  const container = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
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
  const latest = useRef({ write, disabled })
  latest.current = { write, disabled }
  // The one map for this field: switching between the area and the pin moves it, and never builds another.
  const view = useRef(start)
  view.current = start
  const shown = useRef<{ jumpTo(view: { center: [number, number]; zoom: number }): void } | undefined>(undefined)
  useEffect(() => {
    let map: { remove(): void } | undefined
    let live = true
    setFailure('')
    setReady(false)
    setSuggestion(start.pin ? writePin(start.pin.latitude, start.pin.longitude) : '')
    void (async () => {
      try {
        const [{ default: maplibregl }, style] = await Promise.all([import('maplibre-gl'), readStyle(config.style_url, config.interactive), linkStylesheet()])
        if (!live || !container.current) return
        const instance = new maplibregl.Map({ container: container.current, style, ...(start.pin && { center: [start.pin.longitude, start.pin.latitude] }),
          zoom: start.pin ? start.zoom : 2, interactive: config.interactive, scrollZoom: false, dragRotate: false, touchPitch: false, maxPitch: 0 })
        map = instance
        // A choice made while the map loaded is where it opens.
        instance.on('load', () => { const now = view.current; if (now.pin && (now.approximate !== start.approximate || now.pin.latitude !== start.pin?.latitude || now.pin.longitude !== start.pin?.longitude)) instance.jumpTo({ center: [now.pin.longitude, now.pin.latitude], zoom: now.zoom }); shown.current = instance; setFailure(current => current === config.failed_label ? '' : current); setReady(true) })
        instance.on('error', () => { if (!instance.loaded()) setFailure(config.failed_label) })
        if (config.interactive) {
          instance.addControl(new maplibregl.NavigationControl({ showCompass: false }))
          let previous = instance.getCenter().wrap()
          instance.on('moveend', event => {
            const center = instance.getCenter().wrap()
            const moved = center.lat !== previous.lat || center.lng !== previous.lng
            previous = center
            if (moved && event.originalEvent && instance.getZoom() >= 10 && !latest.current.disabled) {
              const candidate = writePin(center.lat, center.lng)
              setSuggestion('')
              latest.current.write(readPin(candidate) ? candidate : '')
            }
          })
        }
        if (!start.pin) {
          try {
            const town = await findTown(start.town.city, start.town.region, start.town.country)
            if (town && live && instance.getZoom() === 2) { setSuggestion(writePin(town[1], town[0])); instance.jumpTo({ center: town, zoom: 13 }) }
          } catch (cause) { if (live) setFailure(say(cause, 'read', config.lookup_failed_label)) }
        }
      } catch { if (live) setFailure(config.failed_label) }
    })()
    return () => { live = false; shown.current = undefined; map?.remove() }
  }, [attempt, selectedCenter])
  // Choosing the general or the specific location, or a pin saved elsewhere, moves the loaded map to the area or the pin; the overlay follows it.
  const switched = useRef({ approximate: start.approximate, pin: placed })
  useEffect(() => {
    if (switched.current.approximate === start.approximate && switched.current.pin === placed) return
    switched.current = { approximate: start.approximate, pin: placed }
    if (start.pin) shown.current?.jumpTo({ center: [start.pin.longitude, start.pin.latitude], zoom: start.zoom })
  }, [start.approximate, placed])
  return <View style={{ gap: 8 }}>
    {config.address_keys ? <Text style={{ color: ink.text }}>{config.address_keys.map(key => draft[key]).filter(Boolean).join(', ')}</Text> : null}
    {config.instruction ? <Text style={{ color: ink.secondary }}>{config.instruction}</Text> : null}<View accessibilityLabel={config.interactive ? config.move_label : field.label} style={{ borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: ink.border, position: 'relative' }}>
    <div ref={container} data-testid="stay-setup-map" data-pin-placed={Boolean(readPin(value))} data-map-drawn={ready} style={{ width: '100%', height: config.interactive ? 400 : 240, ...!config.interactive && { pointerEvents: 'none' as const } }} />
    {/* A saved pin is the middle of its map, so it is drawn at once and the map under it as it arrives. */}
    {(ready || start.pin) && (value || suggestion) ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
      {start.approximate ? <View testID="map-area" style={{ width: AREA_RADIUS * 2, height: AREA_RADIUS * 2, borderRadius: AREA_RADIUS, borderWidth: 1, borderColor: ink.accent, backgroundColor: alpha(ink.accent, 0.15) }} />
        : <View testID="map-pin" style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: ink.shadow, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink.on_scrim }}>⌂</Text></View>}
    </View> : ready ? null : <Text style={{ position: 'absolute', top: '50%', left: 0, right: 0, textAlign: 'center', color: ink.secondary }}>{config.loading_label}</Text>}
    {failure ? <View style={{ position: 'absolute', left: 12, right: 12, top: 12, padding: 8, borderRadius: 8, backgroundColor: ink.background }}><ReadFailure message={failure} retry={() => setAttempt(count => count + 1)} color={ink.accent} /></View> : null}
  </View>
    {ready && suggestion && config.confirm_label && !value ? <Pressable accessibilityRole="button" disabled={disabled}
      onPress={() => write(suggestion)} style={{ minHeight: 44, justifyContent: 'center' }}>
      <Text style={{ color: ink.text, textAlign: 'center', textDecorationLine: 'underline' }}>{config.confirm_label}</Text>
    </Pressable> : null}
  </View>
}
