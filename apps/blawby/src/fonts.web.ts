/** The page's own CSS names the dashboard's fonts (scripts/build-expo-web.mjs): the browser draws with its own font until each face arrives, so it never waits for them. */
export function useDashboardFonts(): [ready: boolean, error: Error | null] {
  return [true, null]
}
