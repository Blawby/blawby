import { getLocales } from 'expo-localization'
import { dashboardAppWords } from '../../../shared/dashboard-app-words'
import { PLATFORM_CATALOG_LOCALES, readPlatformCatalog } from '../../../shared/platform-catalogs'

export function appWords() {
  for (const { languageTag } of getLocales()) {
    const tag = new Intl.Locale(languageTag).maximize()
    if (tag.language === 'en') break
    const supported = PLATFORM_CATALOG_LOCALES.find(candidate => {
      const known = new Intl.Locale(candidate).maximize()
      return known.language === tag.language && known.script === tag.script
    })
    if (!supported) continue
    const catalog = readPlatformCatalog(supported) as Record<string, string>
    return dashboardAppWords(key => catalog['cms.' + key]!)
  }
  return dashboardAppWords((_, english) => english)
}
