import { PLATFORM_THEME_STORAGE_KEY, readPlatformThemePreference } from '~/shared/platform-theme'

export type PlatformThemePreference = 'system' | 'light' | 'dark'
export type PlatformThemeValue = 'light' | 'dark'

export function usePlatformTheme() {
  const preference = useState<PlatformThemePreference>('platform-theme-preference', () => 'system')
  const value = useState<PlatformThemeValue>('platform-theme-value', () => 'light')

  const sync = () => {
    if (import.meta.server) return

    const nextValue: PlatformThemeValue = preference.value === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : preference.value

    value.value = nextValue
    document.documentElement.classList.toggle('dark', nextValue === 'dark')
  }

  const setPreference = (nextPreference: PlatformThemePreference) => {
    preference.value = nextPreference
    if (import.meta.client) {
      localStorage.setItem(PLATFORM_THEME_STORAGE_KEY, nextPreference)
      sync()
    }
  }

  const restore = () => {
    if (import.meta.server) return
    try {
      const stored = readPlatformThemePreference(localStorage, PLATFORM_THEME_STORAGE_KEY)
      if (stored) preference.value = stored
    } catch {
      // System preference remains authoritative when browser storage is unavailable.
    }
    sync()
  }

  return { preference, value, sync, setPreference, restore }
}
