import type { CatalogField } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'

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

/** Where the map first looks: the saved pin, else the town the address names, else the world. */
export function startingView(field: CatalogField, value: string, draft: Record<string, string>) {
  const pin = readPin(value) ?? readPin(draft[field.pin!.center_key ?? ''] ?? '')
  const approximate = Boolean(field.pin!.approximate_when && draft[field.pin!.approximate_when.field] === field.pin!.approximate_when.value)
  return { pin, approximate, town: field.pin!.town ?? { city: draft[field.pin!.city_key ?? ''] ?? '', region: draft[field.pin!.region_key ?? ''] ?? '', country: draft[field.pin!.country_key ?? ''] ?? '' } }
}
