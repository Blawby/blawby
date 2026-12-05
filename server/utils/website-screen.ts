import { HTTPError, type H3Event } from 'nitro'
import { cloudflareEnv } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareSettingsPayload } from '~/server/utils/organization-settings'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { organizationFontOptions } from '~/shared/organization-fonts'
import { SETTINGS_CURRENCIES } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { websiteScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

const settingsCommit = { kind: 'save_organization_settings', path: '/api/dashboard/settings', method: 'PATCH' } as const

/** The website settings screens: lists of leaves and each leaf's form, composed from the one settings resource and saved through the one settings operation. */
export async function readWebsiteScreen(event: H3Event, slug: string, screen: string): Promise<CatalogScreenDocument> {
  const env = cloudflareEnv(event)
  const plan = prepareSettingsPayload({ sql: BATCH_VIEWER.organization }, env)
  const { db, organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  const settings = plan.read(rows)
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const website = `/dashboard/${encodeURIComponent(slug)}/website`
    const form = (title: string, to: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
    commit: { ...settingsCommit, return_to: to }, ...extra,
  })
  const field = (key: string, label: string, value: string | null | undefined, kind: CatalogField['kind'], extra: Partial<CatalogField> = {}): CatalogField =>
    ({ key, label, value: value ?? '', kind, ...extra })
  const text = (key: string, label: string, value: string | null | undefined, extra: Partial<CatalogField> = {}) => field(key, label, value, 'text', { trim: true, ...extra })
  const announcement = settings.announcement ?? { headline: '', description: null, cta_label: null, cta_url: null, dismissible: true, enabled: false, format: 'modal' as const }
  const announcementBase = { announcement: { headline: announcement.headline, description: announcement.description, cta_label: announcement.cta_label, cta_url: announcement.cta_url,
    dismissible: announcement.dismissible, enabled: announcement.enabled, format: announcement.format === 'banner' ? 'banner' : 'modal' } }
  const brand = `${website}/brand`
  const announcementPath = `${brand}/announcement`

  if (screen === 'brand/announcement') {
    const button = [announcement.cta_label, announcement.cta_url].filter(Boolean).join(' · ')
    const visibility = announcement.enabled ? t(announcement.format === 'banner' ? 'top_banner' : 'popup_modal') : platformText(locale, 'cms_metadata.registry.off_ca7981')
    const row = (id: string, label: string, summary: string | undefined): CatalogRow => ({ id, label, summary: summary || undefined, to: `${announcementPath}/${id}`, document: { kind: 'catalog_screen', endpoint: websiteScreenEndpoint(slug, `brand/announcement/${id}`) } })
    return { title: t('announcement'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'visibility', label: '' }, { id: 'content', label: '' }],
      rows: [{ ...row('visibility', t('show_announcement'), visibility), group: 'visibility' },
        { ...row('headline', t('headline'), announcement.headline), group: 'content' }, { ...row('description', t('description_optional'), announcement.description ?? undefined), group: 'content' },
        { ...row('button', t('button_optional'), button), group: 'content' }, { id: 'image', label: t('image_optional'), to: `${announcementPath}/image`, group: 'content' }],
      back_to: brand }
  }
  switch (screen) {
    case 'brand/name': return form(t('brand_name'), brand, [text('name', t('brand_name'), settings.name, { max_length: 50 })], { commit: { ...settingsCommit, return_to: brand, social_cards: { path: `/api/editor/organizations/${encodeURIComponent(settings.id)}/social-cards/regenerate`, label_failed: t('the_name_was_saved_social_cards_still_need_updating'), retry_label: t('retry_social_cards'), updating_label: t('social_cards_are_updating'), done_label: t('social_cards_are_up_to_date') } } })
    case 'brand/description': return form(t('description'), brand, [field('brand_description', t('description'), settings.brand_description, 'textarea', { max_length: 500, optional: true })])
    case 'brand/contact': return form(t('contact_details'), brand, [text('contact_email', t('contact_email'), settings.contact_email, { optional: true })])
    case 'brand/font': return form(t('website_font'), brand, [field('font_preset', t('website_font'), settings.font_preset, 'radio',
      { choices: organizationFontOptions(locale).filter(option => settings.font_choices.some(choice => choice.value === option.value)).map(option => ({ value: option.value, label: option.label })) })])
    case 'brand/announcement/visibility': return form(t('show_announcement'), announcementPath, [
      field('announcement.enabled', t('show_announcement'), String(announcement.enabled), 'toggle', { hint: t('an_alert_shown_to_visitors_on_your_website') }),
      field('announcement.format', t('display_format'), announcementBase.announcement.format, 'radio', { visible_when: [{ field: 'announcement.enabled', values: ['true'] }],
        choices: [{ value: 'banner', label: t('top_banner') }, { value: 'modal', label: t('popup_modal') }] }),
      field('announcement.dismissible', t('stay_closed_once_a_visitor_closes_it'), String(announcement.dismissible), 'toggle', { visible_when: [{ field: 'announcement.enabled', values: ['true'] }] }),
    ], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
    case 'brand/announcement/headline': return form(t('headline'), announcementPath, [text('announcement.headline', t('headline'), announcement.headline, { max_length: 120 })], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
    case 'brand/announcement/description': return form(t('description_optional'), announcementPath, [field('announcement.description', t('description_optional'), announcement.description, 'textarea', { max_length: 500, optional: true, trim: true, empty_as_null: true })], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
    case 'brand/announcement/button': return form(t('button'), announcementPath, [
      text('announcement.cta_label', t('button_label'), announcement.cta_label, { optional: true, empty_as_null: true, placeholder: t('learn_more'), hint: t('optional') }),
      field('announcement.cta_url', t('button_url'), announcement.cta_url, 'url', { optional: true, trim: true, empty_as_null: true, placeholder: t('https_e98a62'), hint: t('optional') }),
    ], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
    case 'preferences/status': {
      const suspended = settings.status === 'suspended'
      return form(t('status'), `${website}/preferences`, [field('status', t('website_status'), settings.status, 'radio', { disabled: suspended,
        choices: [{ value: 'active', label: t('published') }, { value: 'inactive', label: t('draft') }] })],
      suspended ? { lead: t('blawby_has_suspended_this_website_contact_support_to_restore_it') } : {})
    }
    case 'preferences/currency': {
      const names = new Intl.DisplayNames([locale], { type: 'currency' })
      return form(t('choose_a_currency'), `${website}/preferences`, [field('default_currency', t('choose_a_currency'), settings.default_currency, 'radio',
        { choices: SETTINGS_CURRENCIES.map(code => ({ value: code, label: `${names.of(code)} (${code})` })) })])
    }
  }
  throw new HTTPError({ statusCode: 404, message: 'Website settings screen not found' })
}

