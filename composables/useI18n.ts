import { en, de, es, fr, it, ja, ko, th, vi, zh_cn, zh_tw } from '@nuxt/ui/locale'
import { computed } from 'vue'
import { useI18n as useVueI18n } from 'vue-i18n'
import type { PublicLocaleRepresentation } from '~/utils/public-resource-contracts'
import { formatTenantLocalePath } from '~/utils/tenant-locale-path'
import { PLATFORM_LOCALES } from '~/shared/platform-locales'
import { isDashboardAppPath } from '~/shared/auth/return-target'

const UI_LOCALES = { en, de, es, fr, it, ja, ko, th, vi, 'zh-Hans': zh_cn, 'zh-Hant': zh_tw }

export function useI18n() {
  const composer = useVueI18n()
  const uiLocale = computed(() => {
    const language = UI_LOCALES[composer.locale.value as keyof typeof UI_LOCALES]
    if (!language) throw new Error(composer.t('cms.dashboard_component_language_is_unsupported'))
    return language
  })
  const publicLocale = useState<string>('public-locale', () => 'en')
  const sourceLocale = useState<string | null>('public-source-locale', () => null)
  const route = useRoute()
  const router = useRouter()
  const origin = useRequestURL().origin
  const dashboard = computed(() => /^\/dashboard(?:\/|$)/.test(route.path))
  const application = computed(() => dashboard.value || route.meta.layout === 'access')
  const nuxtApp = useNuxtApp()
  const representations = useState<PublicLocaleRepresentation[]>('public-locale-representations', () => [])
  const locales = computed(() => application.value
    ? PLATFORM_LOCALES.map(item => ({ code: item.locale, name: item.label }))
    : representations.value.map(item => ({ code: item.locale, name: item.label })))

  const setLocale = (value: string) => {
    if (application.value) {
      nuxtApp.$setDashboardLocale(value)
      return
    }
    const representation = representations.value.find(item => item.locale === value)
    if (!representation) {
      throw createError({ statusCode: 404, statusMessage: `Locale ${value} is not available for this route` })
    }
    nuxtApp.$setDashboardLocale(value)
    return navigateTo(representation.route_path, { external: true })
  }
  const localePath = (path: string) => {
    if (dashboard.value) return path
    const absolute = /^https?:\/\//i.test(path)
    const url = absolute ? new URL(path) : null
    if (url && (url.origin !== origin || url.username || url.password)) return path
    const source = url ? `${url.pathname}${url.search}${url.hash}` : path
    if (isDashboardAppPath(source)) return path
    if (!sourceLocale.value) throw createError({ statusCode: 500, statusMessage: 'Organization primary language is unavailable' })
    const translated = formatTenantLocalePath(source, publicLocale.value, sourceLocale.value)
    if (translated === source || !source.startsWith('/') || source.startsWith('//')) return path
    const sourceRoute = router.resolve(source)
    const translatedRoute = router.resolve(translated)
    // Application routes such as sign-in keep the route Nuxt actually mounts.
    // Authored pages share the catch-all; built-in public routes have a locale alias.
    if (sourceRoute.path !== '/' && sourceRoute.name !== translatedRoute.name
      && !String(translatedRoute.name).startsWith('localized-')) return path
    return url ? new URL(translated, origin).href : translated
  }

  return { ...composer, uiLocale, locales, setLocale, localePath }
}
