/** The radius of the approximate area a home shared at its general location shows guests. */
export const PUBLIC_AREA_RADIUS_METERS = 2000

/**
 * The approximate area guests are shown for a pin: the center of the fixed 0.02° cell it falls in, which neither exposes the pin nor changes between
 * requests, and the public radius. The public listing, its JSON-LD and every dashboard preview draw this one area.
 */
export function publicArea(pin: { latitude: number; longitude: number }) {
  return {
    latitude: Number(Math.min(89.99, Math.max(-89.99, Math.floor(pin.latitude / 0.02) * 0.02 + 0.01)).toFixed(2)),
    longitude: Number(Math.min(179.99, Math.max(-179.99, Math.floor(pin.longitude / 0.02) * 0.02 + 0.01)).toFixed(2)),
    radius_meters: PUBLIC_AREA_RADIUS_METERS,
  }
}
