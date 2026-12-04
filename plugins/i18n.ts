import { createPlatformI18n, negotiatePlatformLocale, platformLocale } from '~/shared/platform-locales'
import { splitLocalePrefix } from '~/utils/tenant-locale-path'

export default defineNuxtPlugin((nuxtApp) => {
  const route = useRoute()
  const publicLocale = useState<string>('public-locale', () => 'en')
  const sourceLocale = useState<string | null>('public-source-locale', () => null)
  const platform_messages = useState<Record<string, string> | null>('platform-locale-messages', () => null)
  const dashboardLanguage = useCookie<string | null>('blawby-language', { sameSite: 'lax', maxAge: 31_536_000 })
  // The server negotiates the same Accept-Language list the browser sends, so both pick one language.
  const requestLanguage = negotiatePlatformLocale(import.meta.server ? useRequestHeaders(['accept-language'])['accept-language'] : navigator.languages.join(','))
  const i18n = createPlatformI18n('en')

  const setAppLocale = (locale: string, messages: Record<string, string> | null) => {
    const dashboard = /^\/dashboard(?:\/|$)/.test(route.path)
    const application = dashboard || route.meta.layout === 'access'
    const selected = application ? dashboardLanguage.value ?? requestLanguage : locale
    const catalog = platformLocale(selected)
    if (!catalog) throw createError({ statusCode: 422, statusMessage: 'Application language is unsupported' })
    i18n.global.setLocaleMessage(selected, { ...(!application && messages ? messages : catalog.messages) })
    i18n.global.locale.value = selected
  }

  watch([publicLocale, platform_messages, dashboardLanguage, () => route.path], ([locale, messages]) => {
    setAppLocale(locale, messages)
  }, { immediate: true })

  const setDashboardLocale = (locale: string) => {
    if (!platformLocale(locale)) throw createError({ statusCode: 422, statusMessage: 'Application language is unsupported' })
    dashboardLanguage.value = locale
    setAppLocale(publicLocale.value, platform_messages.value)
  }

  useRouter().beforeEach((to, from) => {
    if (to.meta.layout === 'access' && from.matched.length
      && from.meta.layout !== 'access' && !/^\/dashboard(?:\/|$)/.test(from.path)) {
      const prefix = splitLocalePrefix(from.path).localeSegment
      const language = prefix && platformLocale(prefix) ? prefix : sourceLocale.value
      if (!language || !platformLocale(language)) throw createError({ statusCode: 500, statusMessage: 'Organization primary language is unavailable' })
      dashboardLanguage.value = language
    }
  })

  nuxtApp.vueApp.use(i18n)
  return { provide: { appLocale: i18n.global.locale, setAppLocale, setDashboardLocale } }
})
