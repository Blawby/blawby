import { businessCalendarLink } from '~/shared/business-calendar'
import { isCatalogScreenDocument, type BusinessCalendarScreen, type CatalogScreenDocument } from '~/shared/catalog-screen'

type Screen = CatalogScreenDocument & { business_calendar: BusinessCalendarScreen }

export function useBusinessCalendarDocument(day?: MaybeRefOrGetter<string | undefined>, enabled: MaybeRefOrGetter<boolean> = true) {
  const route = useRoute()
  const locale = useNuxtApp().$appLocale
  const api = useDashboardApi()
  const link = computed(() => businessCalendarLink(String(route.params.org_slug), {
    ...route.query,
    ...(!day && typeof route.params.day === 'string' ? { month: route.params.day.slice(0, 7) } : {}),
  }, toValue(day)))
  const source = computed(() => JSON.stringify([link.value.to, locale.value, toValue(enabled)]))
  function read(endpoint: string, signal?: AbortSignal) {
    const target = new URL(endpoint, 'https://calendar.local')
    return api<Screen>(target.pathname, {
      query: Object.fromEntries(target.searchParams),
      validate: (value): value is Screen => isCatalogScreenDocument(value) && Boolean(value.business_calendar), signal,
    })
  }
  const result = useAsyncData(
    () => `business-calendar:${source.value}`,
    async (_nuxt, { signal }) => {
      if (!toValue(enabled)) return null
      const request = source.value
      const document = await read(link.value.document.endpoint, signal)
      return { source: request, document }
    },
  )
  return { result, read, endpoint: computed(() => link.value.document.endpoint), document: computed(() => result.data.value?.source === source.value ? result.data.value.document : undefined) }
}
