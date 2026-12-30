import { HTTPError } from 'nitro'
import { getCookie, type HTTPEvent } from 'nitro/h3'
import { negotiatePlatformLocale, platformLocale } from '~/shared/platform-locales'
import { localizationError } from './localization-errors'

export function canonicalizeLocale(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    localizationError(400, 'LOCALE_NOT_CANONICAL', 'Locale must be a canonical BCP 47 language tag')
  }
  try {
    const canonical = Intl.getCanonicalLocales(value.trim())
    if (canonical.length !== 1 || !canonical[0]) throw new RangeError('Expected one locale')
    return canonical[0]
  } catch {
    localizationError(400, 'LOCALE_NOT_CANONICAL', 'Locale must be a canonical BCP 47 language tag', { locale: value })
  }
}

/** The viewer's UI language: the chosen language, else the best supported Accept-Language match, else English. */
export function applicationLocale(event: HTTPEvent): string {
  const chosen = getCookie(event, 'blawby-language')
  let locale: string
  try {
    locale = chosen === undefined ? negotiatePlatformLocale(event.req.headers.get('accept-language')) : assertExactCanonicalLocale(chosen)
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    throw new HTTPError({ statusCode: 400, message: 'Accept-Language is not a list of language tags', data: { code: 'INVALID_LOCALE', field: 'accept-language' } })
  }
  if (!platformLocale(locale)) throw new HTTPError({ statusCode: 400, message: 'Unsupported application language', data: { code: 'INVALID_LOCALE', field: 'locale' } })
  return locale
}

export function assertExactCanonicalLocale(value: unknown): string {
  const canonical = canonicalizeLocale(value)
  if (value !== canonical) {
    localizationError(404, 'LOCALE_NOT_CANONICAL', 'Locale path must use the exact canonical language tag', {
      locale: value,
      canonical_locale: canonical,
    })
  }
  return canonical
}
