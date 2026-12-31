import type { H3Event } from 'nitro'
export const ANDROID_PACKAGE_NAME = 'com.blawby.app'

// The Blawby iOS app's version, as it sends it in X-Blawby-App-Version:
// marketing version (build), from CFBundleShortVersionString and CFBundleVersion.
const VERSION = /^(\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))? \((\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?\)$/

/** The six numbers of a version string, or null when it is not one. */
export function parseAppVersion(value: string): number[] | null {
  const match = VERSION.exec(value)
  return match ? Array.from({ length: 6 }, (_, index) => Number(match[index + 1] ?? 0)) : null
}

/** Negative, zero or positive as `a` is older than, the same as or newer than `b`. */
export function compareAppVersions(a: number[], b: number[]): number {
  for (let index = 0; index < 6; index++) if (a[index] !== b[index]) return a[index]! - b[index]!
  return 0
}

/**
 * Whether a released Swift build is asking (contract/1.9.6-74): it names its version on every request, and its own screens read a few answers in
 * their earlier shape. The Expo app, which reads the current shape, starts at 2.0.0.
 */
export const releasedApp = (event: H3Event) => {
  const version = event.context.iosAppVersion as number[] | undefined
  return version !== undefined && compareAppVersions(version, [2, 0, 0, 0, 0, 0]) < 0
}

export function appUsesBearerSession(event: H3Event) {
  return !event.req.headers.has('cookie') && /^Bearer\s/i.test(event.req.headers.get('authorization') ?? '')
}

/** The frozen Android host uses bearer sessions and sends no app-platform header. */
export function releasedAndroidApp(event: H3Event) {
  return appUsesBearerSession(event) && !event.req.headers.has('x-blawby-app-platform') && !releasedApp(event)
}

/** Older iOS decoders require availability to equal the inverse of occupancy and manual closure. */
export function calendarShowsBookingWindow(event: H3Event): boolean {
  const version = event.context.iosAppVersion as number[] | undefined
  return version === undefined || compareAppVersions(version, [1, 9, 8, 76, 0, 0]) >= 0
}
