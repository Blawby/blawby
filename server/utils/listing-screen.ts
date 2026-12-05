import { HTTPError, type H3Event } from 'nitro'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { prepareStayHomeDocument, stayAccessFor } from '~/server/domain/stays'
import { STAY_ARRIVAL_TEXT_LIMITS } from '~/shared/stay-arrival'
import { stayCheckInMethods } from '~/shared/stay-listing'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** The screens under a stay listing's editor, composed from the one stay home read and saved through the stay home operation. */
export async function readListingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument> {
  const plan = prepareStayHomeDocument(productId)
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const home = plan.read(rows)
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const commit = (to: string) => access.manage
    ? { kind: 'submit_request' as const, path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, return_to: to } : undefined
  const form = (title: string, to: string, fields: CatalogField[]): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !access.manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'),
    desktop_cancel: true, commit: commit(to),
  })
  const text = (key: keyof typeof STAY_ARRIVAL_TEXT_LIMITS, label: string, kind: 'text' | 'textarea') =>
    ({ key, label, kind, value: home[key] ?? '', optional: true, empty_as_null: true, max_length: STAY_ARRIVAL_TEXT_LIMITS[key] } satisfies CatalogField)
  const methods = stayCheckInMethods(locale)
  const checkIn = `${base}/check-in-method`
  switch (screen) {
    case 'wifi':
      return form(t('wifi_details'), base, [text('wifi_network', t('wifi_network'), 'text'), text('wifi_password', t('wifi_password'), 'text')])
    case 'house-manual': return form(t('house_manual'), base, [text('house_manual', t('house_manual'), 'textarea')])
    case 'directions': return form(t('directions'), base, [text('directions', t('directions'), 'textarea')])
    case 'check-in-method/instructions': return form(t('check_in_instructions'), checkIn, [text('check_in_instructions', t('check_in_instructions'), 'textarea')])
    case 'check-in-method/method':
      return form(t('check_in_method'), checkIn, [{ key: 'check_in_method', label: t('check_in_method'), kind: 'radio', value: home.check_in_method ?? '',
        choices: Object.entries(methods).map(([value, method]) => ({ value, label: method.label, description: method.description, icon: method.icon })) }])
    case 'check-in-method': {
      const method = home.check_in_method ? methods[home.check_in_method] : null
      const row = (id: string, label: string, summary: string, empty: boolean, to: string): CatalogRow =>
        ({ id, label, summary, to, ...(access.manage ? { value: empty ? t('add') : t('edit') } : {}), document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
      return { title: t('check_in_method'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [
        row('check-in-method-choice', method?.label ?? t('how_will_guests_get_inside'), method?.description ?? '', !method, `${checkIn}/method`),
        row('check-in-instructions', t('check_in_instructions'), home.check_in_instructions ?? t('add_the_details_guests_need_to_get_inside'), !home.check_in_instructions, `${checkIn}/instructions`),
      ] }
    }
  }
  throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
}
