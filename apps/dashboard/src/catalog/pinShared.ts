import type { CatalogField } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'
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
