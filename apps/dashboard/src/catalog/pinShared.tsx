import React from 'react'
import { View } from 'react-native'
import { ReadFailure } from '../ReadFailure'
import { Picture } from '../Picture'
import { Text } from '../Typography'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { alpha, type CatalogInk } from './ink'
import { publicArea } from '../../../../shared/public-area'

export interface PinProps { field: CatalogField; value: string; setValue(next: string): void; draft: Record<string, string>; disabled: boolean; ink: CatalogInk }
export type Coordinates = { latitude: number; longitude: number }

export function readPin(value: string): Coordinates | null {
  if (!value) return null
  const pin = JSON.parse(value) as Partial<Coordinates>
  return typeof pin.latitude === 'number' && typeof pin.longitude === 'number' && (pin.latitude !== 0 || pin.longitude !== 0) ? { latitude: pin.latitude, longitude: pin.longitude } : null
}
export const writePin = (latitude: number, longitude: number) => JSON.stringify({ latitude: Number(latitude.toFixed(6)), longitude: Number(longitude.toFixed(6)) })

/** Only the town and region leave the app: a town center is a starting view, never a saved pin. */
export async function findTown(city: string, region: string, country: string): Promise<[number, number] | undefined> {
  if (!city) return undefined
  const url = new URL('https://photon.komoot.io/api/')
  url.search = new URLSearchParams({ q: [city, region, /^[a-z]{2}$/i.test(country) ? '' : country].filter(Boolean).join(', '), .../^[a-z]{2}$/i.test(country) && { countrycode: country }, limit: '1' }).toString()
  const result = await fetch(url).catch((cause: unknown) => {
    throw Object.assign(new Error('Town lookup could not reach its provider', { cause }), { unreachable: true })
  })
  if (!result.ok) throw Object.assign(new Error('Town lookup was refused'), { statusCode: result.status })
  const { features } = await result.json() as { features?: { geometry?: { coordinates?: unknown[] } }[] }
  if (!Array.isArray(features)) throw new Error('Invalid town lookup response')
  const coordinates = features[0]?.geometry?.coordinates
  if (!features.length) return undefined
  if (typeof coordinates?.[0] === 'number' && typeof coordinates[1] === 'number') return readPin(writePin(coordinates[1], coordinates[0])) ? [coordinates[0], coordinates[1]] : undefined
  throw new Error('Invalid town lookup response')
}

const over = { position: 'absolute' as const, top: 0, bottom: 0, left: 0, right: 0 }

/** The middle of the map: the area an approximate one draws, or the marker, its tip on the pin and how to move it said just under it. */
export function PinMarker({ approximate, instruction, ink }: { approximate: boolean; instruction?: string; ink: CatalogInk }) {
  if (approximate) return <View pointerEvents="none" style={{ ...over, alignItems: 'center', justifyContent: 'center' }}>
    <View testID="map-area" style={{ width: AREA_RADIUS * 2, height: AREA_RADIUS * 2, borderRadius: AREA_RADIUS, borderWidth: 1, borderColor: ink.accent, backgroundColor: alpha(ink.accent, 0.15) }} />
  </View>
  return <View pointerEvents="none" style={over}>
    <View style={{ position: 'absolute', bottom: '50%', left: 0, right: 0, alignItems: 'center', paddingBottom: 6 }}>
      <View style={{ position: 'absolute', bottom: 2, width: 12, height: 12, borderRadius: 2, backgroundColor: ink.shadow, transform: [{ rotate: '45deg' }] }} />
      <View testID="map-pin" style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: ink.shadow, alignItems: 'center', justifyContent: 'center' }}><Picture name="i-lucide-house" size={20} color={ink.on_scrim} /></View>
    </View>
    {instruction ? <View style={{ position: 'absolute', top: '50%', left: 12, right: 12, alignItems: 'center', paddingTop: 12 }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, backgroundColor: ink.shadow }}><Text style={{ color: ink.on_scrim, fontSize: 14, lineHeight: 20, fontWeight: '500', textAlign: 'center' }}>{instruction}</Text></View>
    </View> : null}
  </View>
}

/** Along the top of the map: the address it shows, and under it why the map or its town could not be read. */
export function PinHeader({ address, failure, retry, ink }: { address?: string; failure: string; retry(): void; ink: CatalogInk }) {
  return <View pointerEvents="box-none" style={{ position: 'absolute', top: 12, left: 12, right: 12, gap: 8 }}>
    {address ? <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 28, backgroundColor: ink.background }}>
      <Picture name="i-lucide-map-pin" size={20} color={ink.text} /><Text style={{ flex: 1, color: ink.text, fontSize: 16, lineHeight: 22 }}>{address}</Text>
    </View> : null}
    {failure ? <View style={{ padding: 8, borderRadius: 8, backgroundColor: ink.background }}><ReadFailure message={failure} retry={retry} color={ink.accent} /></View> : null}
  </View>
}

/** A map with its address over it is its step's whole screen, so it runs down to the footer; any other keeps its own height. */
export const pinFrame = (field: CatalogField) => field.pin?.address_keys ? { fills: true, box: { flexGrow: 1, minHeight: 400, borderRadius: 24 } } : { fills: false, box: { height: field.pin?.interactive ? 400 : 240, borderRadius: 12 } }
export const pinAddress = (field: CatalogField, draft: Record<string, string>) => field.pin?.address_keys?.map(key => draft[key]).filter(Boolean).join(', ')

/** The radius, in points, of the circle an approximate map draws. */
export const AREA_RADIUS = 56

/**
 * Where the map first looks: the saved pin, else the town the address names, else the world. An approximate map looks at the area guests are shown,
 * zoomed so the circle drawn over it covers the area's radius (a 512-point world tile, as MapLibre's zoom counts).
 */
export function startingView(field: CatalogField, value: string, draft: Record<string, string>) {
  const config = field.pin!
  const approximate = Boolean(config.approximate_when && draft[config.approximate_when.field] === config.approximate_when.value)
  const saved = readPin(value) ?? readPin(draft[config.center_key ?? ''] ?? '')
  // The area guests are shown is the one the public listing projects from the pin: its center and its radius.
  const area = approximate && saved ? publicArea(saved) : null
  const pin = area ? { latitude: area.latitude, longitude: area.longitude } : saved
  const zoom = area ? Math.log2(AREA_RADIUS * 40_075_016.686 * Math.cos(area.latitude * Math.PI / 180) / (512 * area.radius_meters)) : approximate ? 12 : 16
  return { pin, approximate, zoom, town: config.town ?? { city: draft[config.city_key ?? ''] ?? '', region: draft[config.region_key ?? ''] ?? '', country: draft[config.country_key ?? ''] ?? '' } }
}
