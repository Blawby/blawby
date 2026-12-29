import englishManifest from '../i18n/locales/en'
import { flattenLocaleManifest } from './platform-locale-catalog'

export function readPlatformEnglishCatalog() {
  return flattenLocaleManifest(englishManifest)
}
