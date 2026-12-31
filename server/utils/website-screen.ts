import { catalogFilterLink, websiteScreenEndpoint } from '~/shared/catalog-routes'
import { postHeading } from '~/shared/posts'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareOrganizationLanguageSettings } from '~/server/utils/organization-languages'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { organizationDomainsDashboardPayload, prepareOrganizationDomains } from '~/server/utils/domain-read-model'
import { REDIRECT_STATUS_CODES, redirectsQuery, type SiteRedirect } from '~/server/utils/content/redirects'
import { prepareTenantPages } from '~/server/utils/content/pages'
import { prepareSettingsPayload, prepareWebsiteSettings } from '~/server/utils/organization-settings'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { siteNavigationLabelKey, siteNavigationLabels } from '~/utils/site-navigation'
import { formQuestionsSummary } from '~/server/utils/form-question-editing'
import { consultationChoiceDefinitions, websitePreferencesRows, websiteSettingsDisplay } from '~/shared/organization-settings'
import { SITE_PALETTE_MODES, SITE_PALETTE_ROLES, STARTER_PALETTES } from '~/shared/site-palette'
import { organizationFontOptions } from '~/shared/organization-fonts'
import { SETTINGS_CURRENCIES, settingsCurrencySymbolKey } from '~/shared/currencies'
import { ORIGINAL_LOGO_PRESENTATION } from '~/shared/media-placement-contract'
import { openedFrom } from '~/shared/dashboard-route'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import type { PublicationSchedule } from '~/server/domain/scheduled-publications'
import { formatTimestamp } from '~/utils/timezone'
import { pageTasks, sectionCount } from '~/server/utils/page-screens'
import { canWriteDemoOrganization } from '~/server/utils/platform-admin-users'
import { hasPlatformAdminPermission } from '~/server/utils/platform-admin-access'
import { hasCompletedWebsiteSetup, isPublicWebsite, WEBSITE_ONBOARDING_PATH } from '~/shared/onboarding-flow'
import { prepareActiveOnboardingDraft } from '~/server/utils/onboarding-drafts'

/** A refused settings form can still show the saved values. */
export function readOnlySettingsForm(document: CatalogScreenDocument, locale: string, summary?: string): CatalogScreenDocument {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const { fields, commit, logo_edit, save_label, cancel_label, desktop_cancel, allow_unchanged, require_valid_save, ...view } = document
  const values = fields.flatMap((field): CatalogRow[] => {
    if (field.kind === 'palette' || field.kind === 'navigation' || field.kind === 'records') return []
    const value = field.kind === 'toggle' ? t(field.value === 'true' ? 'on' : 'off_ca7981')
      : field.choices?.find(choice => choice.value === field.value)?.label ?? field.value
    return [{ id: field.key, label: field.label, ...(field.kind === 'upload'
      ? { image: field.display_url ?? undefined, summary: field.display_url ? undefined : t('not_set') }
      : { summary: value || t('not_set') }) }]
  })
  const logos = logo_edit?.logos.map(logo => ({ id: logo.slot, label: logo.title, image: logo.preview_url ?? undefined, summary: logo.preview_url ? undefined : t('not_set') })) ?? []
  const lead = summary ?? (values.length === 1 && values[0]!.label === document.title && !values[0]!.image ? values[0]!.summary : undefined)
  return { ...view, fields: [], back_to: document.back_to ?? (commit && 'return_to' in commit ? commit.return_to : undefined), lead, rows: [...view.rows.filter(row => !row.action && !row.menu), ...(!lead ? values : []), ...logos] }
}

/**
 * A website settings screen as a pane: lists of leaves and each leaf's form, composed from the one settings resource and saved through the one
 * settings operation. The dashboard page's batch carries its statements.
 */
export function websiteScreenPane(event: H3Event, slug: string, screen: string): MemberPane<CatalogScreenDocument> {
  const env = cloudflareEnv(event)
  const plan = screen === 'index' ? prepareWebsiteSettings({ sql: BATCH_VIEWER.organization }, env) : prepareSettingsPayload({ sql: BATCH_VIEWER.organization }, env)
  const pagePlan = screen === 'brand/navigation' ? prepareTenantPages({ sql: BATCH_VIEWER.organization }) : undefined
  const languagePlan = screen === 'preferences/localization' ? prepareOrganizationLanguageSettings({ sql: BATCH_VIEWER.organization }, true) : undefined
  const domainsPlan = screen === 'preferences/domains' ? { domains: prepareOrganizationDomains({ sql: BATCH_VIEWER.organization }), plan: prepareOrganizationPlan({ sql: BATCH_VIEWER.organization }) } : undefined
  const redirectsPlan = screen === 'preferences/redirects' ? redirectsQuery({ sql: BATCH_VIEWER.organization }) : undefined
  const draftPlan = screen === 'preferences/status' ? prepareActiveOnboardingDraft({ query: BATCH_VIEWER.user }, true) : undefined
  const extra = [...pagePlan?.queries ?? [], ...languagePlan?.queries ?? [], ...domainsPlan ? [...domainsPlan.domains.queries, domainsPlan.plan.query] : [], ...redirectsPlan ? [redirectsPlan] : [], ...draftPlan ? [draftPlan.query] : []]
  const website = `/dashboard/${encodeURIComponent(slug)}/website`
  // The index opens the site's pages beside it.
  const opens = screen === 'index' ? `${website}/pages` : undefined
  return { slug, statements: [...plan.queries, ...extra], opens, read: async ({ db, organization, rows, session }) => {
    await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
    const locale = applicationLocale(event)
    const resource = await plan.read(rows.slice(0, plan.queries.length), slug, locale)
    const settings = 'settings' in resource ? resource.settings : resource
    const sitePages = pagePlan?.read(rows.slice(plan.queries.length), settings.id).pages ?? []
    const languages = languagePlan?.read(rows.slice(plan.queries.length), settings.id, slug)
    const extraRows = rows.slice(plan.queries.length)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const settingsPath = `/api/dashboard/settings?org=${encodeURIComponent(slug)}`
    const settingsCommit = { kind: 'save_organization_settings', path: settingsPath, method: 'PATCH' } as const
    const canWriteSettings = canWriteDemoOrganization(organization, hasPlatformAdminPermission(session.user.role))
    const settingsDocument = (document: CatalogScreenDocument, summary?: string): CatalogScreenDocument =>
      !canWriteSettings && ((document.commit && 'path' in document.commit && document.commit.path === settingsPath) || document.logo_edit?.path === settingsPath)
        ? readOnlySettingsForm(document, locale, summary) : document
    const form = (title: string, to: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, summary?: string): CatalogScreenDocument => settingsDocument({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      commit: { ...settingsCommit, return_to: to }, ...extra,
    }, summary)
    const field = (key: string, label: string, value: string | null | undefined, kind: CatalogField['kind'], extra: Partial<CatalogField> = {}): CatalogField =>
      ({ key, label, value: value ?? '', kind, ...extra })
    const text = (key: string, label: string, value: string | null | undefined, extra: Partial<CatalogField> = {}) => field(key, label, value, 'text', { trim: true, ...extra })
    const announcement = settings.announcement ?? { headline: '', description: null, cta_label: null, cta_url: null, dismissible: true, enabled: false, format: 'modal' as const }
    const announcementBase = { announcement: { headline: announcement.headline, description: announcement.description, cta_label: announcement.cta_label, cta_url: announcement.cta_url,
      dismissible: announcement.dismissible, enabled: announcement.enabled, format: announcement.format === 'banner' ? 'banner' : 'modal' } }
    const brand = `${website}/brand`
    // A card that could not be drawn is said where the owner sets its image, whichever change asked for it, and drawn again from there.
    const cards = settings.social_card_refresh
    const socialCardsPath = `/api/editor/organizations/${encodeURIComponent(settings.id)}/social-cards/regenerate`
    const cardsFailed = cards?.status === 'failed' ? t('social_cards_still_need_updating') : undefined
    const image = (title: string, back: string, slot: 'favicon' | 'social_share' | 'announcement', upload: string): CatalogScreenDocument => {
      const item = settings.media.find(entry => entry.slot === slot)
      const photo = { path: `/api/editor/organizations/${encodeURIComponent(settings.id)}/media/upload`, field: 'image' as const, accept: 'image' as const, ...uploadLimit(locale, MAX_IMAGE_BYTES),
        choose_label: upload, replace_label: upload, remove_label: t('remove_photo') }
      return settingsDocument({ title, presentation: dashboardPresentation, rows: [], back_to: back, save_label: t('save'),
        fields: [{ key: 'media.0.asset_id', label: title, kind: 'upload', value: item?.asset_id ?? '', display_url: item?.kind === 'image' ? item.public_url : null, optional: true, empty_as_null: true, upload: photo }],
        commit: { kind: 'submit_request', path: settingsPath, method: 'PATCH', base: { media: [{ slot }] }, return_to: back } })
    }
    const preferences = `${website}/preferences`
    const announcementPath = `${brand}/announcement`

    const link = (id: string, label: string, to: string, summary?: string | null, icon?: string, group?: string): CatalogRow =>
      ({ id, label, summary: summary || undefined, icon, group, to, document: { kind: 'catalog_screen', endpoint: websiteScreenEndpoint(slug, to.slice(website.length + 1).split('?')[0]!) } })
    const brandHeader = (to: string): CatalogRow => ({ id: 'logo', label: settings.name ?? '', summary: websiteSettingsDisplay(settings, locale).vertical_label,
      image: settings.media.find(item => item.slot === 'logo')?.public_url ?? undefined, avatar: true, to })
    if (screen === 'index') {
      const display = websiteSettingsDisplay(settings, locale)
      const published = isPublicWebsite(settings)
      const site = resource as Awaited<ReturnType<ReturnType<typeof prepareWebsiteSettings>['read']>>
      const content = (id: string) => site.content_editors.find(editor => editor.id === id)
      // The pages as their own titles, the home page first, each with its photo and how many sections it has.
      const listed = site.pages.slice().sort((left, right) => Number(right.path === '/') - Number(left.path === '/'))
      const tasks = pageTasks(site.pages, slug, locale, settings.vertical).length
      const day = (iso: string) => formatTimestamp(iso, locale, settings.timezone, { month: 'short', day: 'numeric' })
      // An editor's first three records, each its title, whether it is live, when and where it is filed, then how many more there are.
      const recent = (id: string, icon: string, items: Array<{ title?: unknown; status?: unknown; published_at?: unknown; publication_schedule?: PublicationSchedule | null; total: number; category?: { name: string } | null; cover?: { thumbnail_url?: string | null; public_url?: string | null } | null }>): CatalogRow[] => {
        const editor = content(id)
        return editor ? [{ id: `website-${id}-featured-card`, label: editor.label, summary: editor.summary, to: editor.to, group: 'content',
          features: items.map(item => ({ label: String(item.title ?? ''), summary: [t(String(item.status)), item.status === 'scheduled' ? day(item.publication_schedule!.published_at) : typeof item.published_at === 'string' ? day(item.published_at) : '', item.category?.name].filter(Boolean).join(' · '),
            image: item.cover?.thumbnail_url || item.cover?.public_url || null, icon })),
          ...(items[0] && items[0].total > 3 ? { more_label: t('value_1_more', { value_1: items[0].total - 3 }) } : {}) }] : []
      }
      const pages = content('pages')
      const rating = settings.average_rating !== null ? `${Number(settings.average_rating).toFixed(1)}★` : '—'
      const years = Math.max(1, new Date().getFullYear() - new Date(settings.created_at ?? Date.now()).getFullYear())
      return { title: t('website'), presentation: dashboardPresentation, fields: [], row_style: 'cards', auto_open: opens,
        header_actions: [{ id: 'preferences', label: t('website_preferences'), icon: 'i-lucide-settings', to: preferences }],
        groups: [{ id: 'status', label: '' }, { id: 'content', label: '' }, { id: 'brand', label: t('about_the_business') }],
        rows: [
          { id: 'website-status-banner', label: display.status_label, group: 'status', status: published ? 'success' : settings.status === 'suspended' ? 'error' : 'neutral',
            summary: t(published ? 'anyone_can_visit_the_website_and_search_engines_can_list_it' : settings.status === 'suspended' ? 'blawby_has_suspended_this_website_contact_support_to_restore_it' : hasCompletedWebsiteSetup(settings) ? 'your_website_is_in_draft_mode_and_not_visible_to_the_public' : 'finish_setting_up_your_website_before_publishing'),
            ...settings.status === 'suspended' ? {} : { to: `${website}/preferences/status?from=website` } },
          ...pages ? [{ id: 'website-pages-featured-card', label: pages.label, summary: `${site.pages.length} ${t(site.pages.length === 1 ? 'page_366031' : 'pages_bfa062')}`, to: pages.to, group: 'content',
            features: listed.slice(0, 3).map(page => ({ label: page.path === '/' ? t('home') : page.title, summary: sectionCount(page.section_count, locale), image: page.image_url, icon: 'i-lucide-file-text' })),
            ...(listed.length > 3 ? { more_label: t('value_1_more', { value_1: listed.length - 3 }) } : {}),
            ...!tasks ? { note: { label: t('all_pages_ready'), status: 'success' as const } } : {} },
            ...tasks ? [{ id: 'website-page-tasks', label: tasks === 1 ? t('you_have_1_task') : t('you_have_value_1_tasks', { value_1: tasks }), to: `${website}/pages/tasks`, group: 'content' }] : []] : [],
          ...recent('blog', 'i-lucide-newspaper', site.articles),
          ...recent('posts', 'i-lucide-megaphone', site.posts.map(post => ({ ...post, title: postHeading(post) ?? t('no_headline') }))),
          { id: 'website-booking-card', label: display.booking_title, summary: display.booking_summary, to: `${website}/booking`, group: 'content' },
          ...site.content_editors.filter(editor => !['pages', 'blog', 'posts'].includes(editor.id)).map(editor => ({ id: editor.id, label: editor.label, summary: editor.id === 'qa' ? undefined : editor.summary, to: editor.to, group: 'content',
            ...editor.id === 'newsletter' ? { icon: 'i-lucide-mail-plus' } : {} })),
          { ...brandHeader(brand), id: 'website-brand-featured-card', group: 'brand' },
          { id: 'website-view-reviews', label: t('view_reviews'), group: 'brand', to: `${website}/reviews` },
          // Reviews and the rating open the reviews; the years beside them are the business's own.
          { id: 'website-brand-reviews', label: t('view_rating_and_reviews'), group: 'brand', to: `${website}/reviews`, columns: [
            { label: String(settings.reviews_count ?? 0), value: t('reviews') }, { label: rating, value: t('rating') }, { label: String(years), value: t(years === 1 ? 'year_active' : 'years_active') }] },
        ] }
    }
    if (screen === 'booking') {
      const display = websiteSettingsDisplay(settings, locale)
      const questions = settings.inquiry_questions
      const consultation = settings.consultation_mode && settings.consultation_choices?.length
      const rows: CatalogRow[] = [
        ...settings.vertical === 'lodging' && settings.stay_booking_summary ? [{ id: 'home-booking-methods', label: display.booking_summary, ...catalogFilterLink(slug, 'stay') }] : [],
        ...settings.vertical === 'lodging' ? [{ id: 'payout', label: t('how_you_get_paid'), to: `/dashboard/${encodeURIComponent(slug)}/payments/payout-method` }] : [],
        { id: 'booking-intake-questions-link', label: t('intake_questions'), summary: questions.length ? formQuestionsSummary(questions, locale) : t('no_custom_questions_contact_fields_only'), to: `${website}/inquiry-form` },
      ]
      const choices = consultation ? settings.consultation_choices!.map(choice => consultationChoiceDefinitions(locale)[choice.value]) : []
      const base = { title: display.booking_title, presentation: dashboardPresentation, rows, back_to: website }
      if (!choices.length) return { ...base, fields: [] }
      const options = choices.map(choice => ({ value: choice.value, label: choice.label, description: choice.description }))
      return form(display.booking_title, website, [field('mode', display.booking_title, settings.consultation_mode, 'radio', { choices: options })],
          { ...base, rows, commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(settings.id)}/consultation`, method: 'PUT' } })
    }
    if (screen === 'brand') {
      const display = websiteSettingsDisplay(settings, locale)
      const navigation = settings.navigation
      const navigationSummary = navigation ? [navigation.header ? `${navigation.header.length} ${t('header_links').toLowerCase()}` : null,
        navigation.footer_columns ? `${navigation.footer_columns.length} ${t('footer_columns').toLowerCase()}` : null, navigation.header_action ? t('header_button').toLowerCase() : null].filter(Boolean).join(' · ') || t('automatic') : t('automatic')
      return { title: t('brand'), presentation: dashboardPresentation, fields: [], back_to: website,
        // Translating the brand is a row of this list; the sheet it opens names the words that can be translated.
        ...canWriteSettings && { localization: { ...translationControl(locale, slug), organization_id: settings.id, resource_type: 'organization', resource_id: settings.id, resource_label: settings.name ?? t('brand'), settings_path: `${preferences}/localization`, row_trigger: true,
          fields: [{ key: 'name', label: t('brand_name'), source: settings.name }, { key: 'brand_description', label: t('description'), source: settings.brand_description, multiline: true, rows: 6 },
            ...siteNavigationLabels(settings.navigation ?? null).map(label => ({ key: `navigation.${siteNavigationLabelKey(label)}`, label: platformText(locale, 'cms.navigation_value_1', { value_1: label }), source: label }))] } },
        // The logo leads at a size the owner can inspect, and says plainly that it opens its editor.
        rows: [{ ...brandHeader(`${brand}/logo`), label: t('logo'), summary: settings.name ?? '', avatar: undefined, image: settings.media.find(item => item.slot === 'logo')?.public_url ?? null, icon: 'i-lucide-image-plus', image_size: 96, image_fit: 'contain', value_detail: canWriteSettings ? t('edit') : undefined },
        link('name', t('brand_name'), `${brand}/name`, settings.name, 'i-lucide-building-2'),
        link('description', t('description'), `${brand}/description`, settings.brand_description || t('not_set'), 'i-lucide-file-text'),
        link('contact', t('contact_details'), `${brand}/contact`, settings.contact_email || t('not_set'), 'i-lucide-mail'),
        link('announcement', t('announcement'), announcementPath, announcement.enabled ? announcement.headline || t('not_set') : t('off_ca7981'), 'i-lucide-megaphone'),
        ...(settings.palette ? [link('color', t('colors'), `${brand}/color`, settings.palette_source === 'custom' ? t('your_colors') : t('default_colors'), 'i-lucide-palette')] : []),
        link('font', t('website_font'), `${brand}/font`, display.font_label, 'i-lucide-type'),
        link('navigation', t('navigation'), `${brand}/navigation`, navigationSummary, 'i-lucide-menu'),
        link('favicon', t('favicon'), `${brand}/favicon`, settings.media.some(item => item.slot === 'favicon') ? t('icon_selected') : t('not_set'), 'i-lucide-globe'),
        { ...link('sharing-image', t('social_sharing_image'), `${brand}/sharing-image`, cardsFailed ?? (settings.media.some(item => item.slot === 'social_share') ? t('image_selected') : t('not_set')), 'i-lucide-share-2'), ...(cardsFailed && { status: 'error' as const }) },
        ...canWriteSettings ? [{ id: 'translations', label: t('translations'), icon: 'i-lucide-languages', to: `${brand}?editMode=translations` }] : []] }
    }
    if (screen === 'preferences') {
      const display = websiteSettingsDisplay(settings, locale)
      return { title: t('preferences'), presentation: dashboardPresentation, fields: [], back_to: website,
        rows: websitePreferencesRows(slug, { ...settings, display }, locale).filter(row => row.to).map(({ native: _native, ...row }) => row) }
    }
    if (screen === 'brand/announcement') {
      const button = [announcement.cta_label, announcement.cta_url].filter(Boolean).join(' · ')
      const visibility = announcement.enabled ? t(announcement.format === 'banner' ? 'top_banner' : 'popup_modal') : t('off_ca7981')
      const row = (id: string, label: string, summary: string | undefined): CatalogRow => ({ id, label, summary: summary || undefined, to: `${announcementPath}/${id}`, document: { kind: 'catalog_screen', endpoint: websiteScreenEndpoint(slug, `brand/announcement/${id}`) } })
      return { title: t('announcement'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'visibility', label: '' }, { id: 'content', label: '' }],
        rows: [{ ...row('visibility', t('show_announcement'), visibility), group: 'visibility' },
          { ...row('headline', t('headline'), announcement.headline), group: 'content' }, { ...row('description', t('description_optional'), announcement.description ?? undefined), group: 'content' },
          { ...row('button', t('button_optional'), button), group: 'content' }, { id: 'image', label: t('image_optional'), to: `${announcementPath}/image`, group: 'content' }],
        back_to: brand }
    }
    switch (screen) {
      case 'brand/name': return form(t('brand_name'), brand, [text('name', t('brand_name'), settings.name, { max_length: 50, text_editor: {} })], { commit: { ...settingsCommit, return_to: brand, social_cards: { path: socialCardsPath, label_failed: t('the_name_was_saved_social_cards_still_need_updating'), retry_label: t('retry_social_cards'), updating_label: t('social_cards_are_updating'), done_label: t('social_cards_are_up_to_date') } } })
      case 'brand/description': return form(t('description'), brand, [field('brand_description', t('description'), settings.brand_description, 'textarea', { max_length: 500, optional: true })])
      case 'brand/contact': return form(t('contact_details'), brand, [field('contact_email', t('contact_email'), settings.contact_email, 'email', { optional: true, trim: true })])
      case 'brand/color': {
        if (!settings.palette) return form(t('colors'), brand, [], { lead: t('blawby_s_own_site_keeps_its_colors'), save_label: undefined, cancel_label: undefined })
        return form(t('colors'), brand, [field('palette', t('colors'), JSON.stringify(settings.palette), 'palette', { palette: {
          roles: SITE_PALETTE_ROLES.map(entry => ({ role: entry.role, label: t(`palette_${entry.role}`), rule: t(`palette_${entry.role}_rule`) })), modes: [...SITE_PALETTE_MODES],
          mode_labels: Object.fromEntries(SITE_PALETTE_MODES.map(mode => [mode, t(`palette_${mode}`)])),
          starters: STARTER_PALETTES.map(starter => ({ id: starter.id, label: t(`palette_${starter.id}`), palette: { light: { ...starter.palette.light }, dark: { ...starter.palette.dark } } })),
          preview: { label: t('preview'), heading: settings.name ?? t('welcome_in'), detail: settings.brand_description, action: t('contact_us') },
          labels: { starters: t('start_from_a_palette'), starters_hint: t('each_sets_light_and_dark_colors_together_you_can_adjust_any_of'), colors: t('your_colors'), role: t('role'),
            use_starter: platformText(locale, 'cms.use_the_value_1_palette', { value_1: '{role}' }), color: platformText(locale, 'cms.value_1_value_2_hex_color', { value_1: '{role}', value_2: '{mode}' }),
            below: platformText(locale, 'cms.below_value_1_1', { value_1: '{minimum}' }), note: t('borders_tints_and_hover_states_are_made_from_these_ratios_are_wcag') },
          ...(settings.palette_source === 'custom' ? { reset: { label: t('use_the_default_colors'), path: settingsPath } } : {}),
        } })], {}, t(settings.palette_source === 'custom' ? 'your_colors' : 'default_colors'))
      }
      case 'brand/navigation': {
        const labels = Object.fromEntries(['header_links', 'add_link', 'add_dropdown', 'use_automatic_links', 'dropdown_name', 'link_text', 'add_a_link_to_this_dropdown', 'header_button', 'button_text', 'contact_us', 'use_automatic_button',
          'footer_columns', 'column_title', 'add_a_link_to_this_column', 'add_column', 'use_automatic_columns', 'a_page', 'a_path_on_this_site', 'another_website', 'link_to', 'choose_a_page', 'page', 'path', 'move_up', 'move_down', 'remove', 'automatic', 'edit']
          .map(key => [key, t(key)]).concat([['path_placeholder', t('blog_8caafe')], ['url_placeholder', t('https_66dfee')], ['url', t('another_website')]]))
        return form(t('navigation'), brand, [field('navigation', t('navigation'), settings.navigation ? JSON.stringify(settings.navigation) : '', 'navigation', { optional: true, empty_as_null: true,
          navigation: { pages: sitePages.map(page => ({ id: page.page_id, title: page.title, path: page.path })), limits: { header: 8, children: 12, columns: 4, links: 12 }, labels } })],
        { lead: t('the_links_in_your_website_s_header_and_footer_anything_left_automatic'), commit: { ...settingsCommit, base: { expected_navigation_revision: settings.navigation_revision }, return_to: brand } },
        siteNavigationLabels(settings.navigation ?? null).join(' · ') || t('automatic'))
      }
      case 'brand/favicon': return image(t('favicon'), brand, 'favicon', t('select_favicon'))
      case 'brand/sharing-image': {
        const sharingImage = image(t('social_sharing_image'), brand, 'social_share', t('select_social_sharing_image'))
        if (!cards || !cardsFailed) return sharingImage
        return { ...sharingImage, rows: [...sharingImage.rows, { id: 'social-cards', label: cardsFailed, status: 'error',
          action: { kind: 'request', label: t('retry_social_cards'), requests: [{ path: socialCardsPath, method: 'POST', body: { refresh_id: cards.id } }] } }] }
      }
      case 'brand/announcement/image': return image(t('image_optional'), announcementPath, 'announcement', t('select_announcement_image'))
      case 'brand/logo': {
        const labels = Object.fromEntries(['shape', 'focus', 'preview', 'whole_logo', 'square', 'circle', 'phone', 'desktop', 'save', 'cancel', 'remove_photo'].map(key => [key, t(key)])
          .concat([['shape_of', platformText(locale, 'cms.value_1_shape', { value_1: '{title}' })], ['set_focus', platformText(locale, 'cms.set_the_value_1_focus', { value_1: '{title}' })]]))
        const logo = (slot: 'logo' | 'logo_dark', title: string, hint: string, picker: string) => {
          const item = settings.media.find(entry => entry.slot === slot)
          return { slot, title, hint, picker_title: picker, asset_id: item?.asset_id ?? null, preview_url: item?.kind === 'image' ? item.public_url : null, presentation: item?.presentation ?? ORIGINAL_LOGO_PRESENTATION }
        }
        return settingsDocument({ title: t('logo'), presentation: dashboardPresentation, rows: [], fields: [], back_to: brand, logo_edit: { organization_id: settings.id, path: settingsPath, labels, upload: { path: `/api/editor/organizations/${settings.id}/media/upload`, field: 'image', ...uploadLimit(locale, MAX_IMAGE_BYTES)},
          logos: [logo('logo', t('logo'), t('shown_in_the_header_and_footer'), t('logo')), logo('logo_dark', t('logo_for_dark_backgrounds'), t('optional_shown_instead_in_dark_mode_for_a_logo_that_is_dark'), t('logo_for_dark_backgrounds'))] } })
      }
      case 'preferences/reviews': return form(t('review_settings'), preferences, [
        field('automatic_review_requests', t('automatic_review_requests'), String(settings.automatic_review_requests), 'toggle'),
      ], { back_to: preferences, rows: [
        { id: 'mode', label: t('guest_reviews'), summary: t('guest_reviews_submitted_for_publication_require_approval_reviews_imported_from_google_maps') },
        { id: 'reviews', label: t('manage_reviews'), to: `${website}/reviews` },
      ] })
      case 'preferences/redirects': {
        const redirects = extraRows[0]!.results as SiteRedirect[]
        const type = (behavior: string, status: number) => t(behavior === 'gone' ? '410_gone' : `${status}_${status === 301 || status === 308 ? 'permanent' : 'temporary'}`)
        const base = `/api/editor/organizations/${encodeURIComponent(settings.id)}/redirects`
        const redirecting = REDIRECT_STATUS_CODES.map(String)
        return { ...form(t('redirects'), preferences, [
          text('redirects.0.from_path', t('from'), '', { placeholder: t('old_page'), optional: false }),
          text('redirects.0.to_path', t('to'), '', { placeholder: t('new_page'), optional: false, visible_when: [{ field: 'redirects.0.type', values: redirecting }] }),
          field('redirects.0.type', t('type'), '301', 'select', { choices: [...redirecting.map(code => ({ value: code, label: type('redirect', Number(code)), body: { status_code: Number(code) } })), { value: 'gone', label: t('410_gone'), body: { behavior: 'gone' } }] }),
        ], { require_valid_save: true, save_label: t('add_redirect'), groups: [{ id: 'redirects', label: '', empty_label: t('no_redirects'), empty_illustration: '/images/empty-states/domains.webp' }], cancel_label: undefined, desktop_cancel: undefined, commit: { kind: 'submit_request', path: base, method: 'POST' } }),
        rows: redirects.map(row => ({ id: row.id, group: 'redirects', label: row.from_path, summary: [row.to_path, type(row.behavior, row.status_code)].filter(Boolean).join(' · '),
          value_detail: formatTimestamp(row.created_at, locale, settings.timezone, { dateStyle: 'medium' }),
          action: { kind: 'request' as const, label: t('delete_redirect'), requests: [{ path: `${base}/${encodeURIComponent(row.id)}`, method: 'DELETE' as const }],
            confirm: { title: platformText(locale, 'cms.delete_the_redirect_from_value_1', { value_1: row.from_path }), detail: t('visitors_to_the_old_path_will_no_longer_be_sent_on'), confirm_label: t('delete_redirect'), cancel_label: t('keep_redirect') } } })) }
      }
      case 'preferences/domains': {
        const payload = await organizationDomainsDashboardPayload(domainsPlan!.domains.read(extraRows), organization, env, domainsPlan!.plan.read(extraRows.at(-1)!, organization.id), locale)
        const base = `/api/organizations/${encodeURIComponent(settings.id)}/domains`
        const published = isPublicWebsite(settings)
        const privateStatus = t(settings.status === 'suspended' ? 'suspended' : hasCompletedWebsiteSetup(settings) ? 'private' : 'setup_not_finished')
        const state = (status: string) => t(status === 'pending' ? 'dns_required' : status === 'verifying' ? 'checking_domain' : status)
        const groups = [{ id: 'address', label: '' }, { id: 'custom', label: t('custom_domain') }, ...payload.domain_groups.map(group => ({ id: `domain-${group.id}`, label: group.domain }))]
        const rows = [
          ...payload.included_address && !payload.included_address.url ? [{ id: 'included-address', label: payload.included_address.host, summary: privateStatus, group: 'address' }] : [],
          ...payload.action?.to ? [{ id: 'domain-plans', label: t('view_plans'), to: payload.action.to, group: 'custom' }] : [],
          ...payload.domain_groups.flatMap(group => {
            const id = `domain-${group.id}`
            const customs = group.domains.filter(domain => domain.type === 'custom')
            return [
              { id: `${id}-site`, label: group.domain, summary: group.status === 'active' && !published ? privateStatus : state(group.status),
                lines: group.www_domain_id ? [platformText(locale, 'cms.www_value_1_redirects_to_value_2', { value_1: group.root_domain, value_2: group.domain })] : [],
                ...published && group.status === 'active' ? { external_url: `https://${group.domain}` } : {}, group: id },
              ...group.warning || group.error ? [{ id: `${id}-issue`, label: t(group.error ? 'action_required' : 'needs_attention'), summary: group.error ?? group.warning ?? undefined, status: group.error ? 'error' as const : 'neutral' as const, group: id }] : [],
              ...group.status === 'active' ? [] : group.records.map((record, index) => ({ id: `${id}-record-${index}`, label: `${record.type} ${record.name}`, summary: record.value, copy_value: record.value, group: id })),
              { id: `${id}-checked`, label: group.last_synced_at ? platformText(locale, 'cms.last_checked_value_1', { value_1: formatTimestamp(group.last_synced_at, locale, settings.timezone, { dateStyle: 'medium', timeStyle: 'short' }) }) : t('not_checked_yet'), group: id },
              ...group.primary_domain_id && group.status !== 'active' ? [{ id: `${id}-check`, label: t('check_dns'), icon: 'i-lucide-refresh-cw', group: id,
                action: { kind: 'request' as const, label: t('check_dns'), requests: [{ path: `${base}/${encodeURIComponent(group.primary_domain_id)}/sync`, method: 'POST' as const }] } }] : [],
              ...group.primary_domain_id && group.status === 'active' && group.role !== 'canonical' ? [{ id: `${id}-primary`, label: t('make_primary'), icon: 'i-lucide-star', group: id,
                action: { kind: 'request' as const, label: t('make_primary'), requests: [{ path: `${base}/${encodeURIComponent(group.primary_domain_id)}`, method: 'PATCH' as const, body: { role: 'canonical' } }] } }] : [],
              ...customs.length ? [{ id: `${id}-remove`, label: platformText(locale, 'cms.remove_value_1', { value_1: group.domain }), icon: 'i-lucide-trash-2', group: id,
                action: { kind: 'request' as const, label: platformText(locale, 'cms.remove_value_1', { value_1: group.domain }), requests: customs.map(domain => ({ path: `${base}/${encodeURIComponent(domain.id)}`, method: 'DELETE' as const })),
                  confirm: { title: platformText(locale, 'cms.remove_value_1', { value_1: group.domain }), detail: t('the_domain_stops_serving_this_site'), confirm_label: t('remove_domain'), cancel_label: t('keep_domain') } } }] : [],
            ]
          }),
        ]
        const connect = payload.action && !payload.action.to
        const live = payload.included_address?.url
        // The address the site answers at now leads; then the domain to connect, and last the warning about changing its DNS.
        return { ...form(t('domains'), preferences, connect ? [
          field('domain', t('domain_name'), '', 'text', { trim: true, placeholder: t('example_com') }),
          field('acknowledge_live_cutover', t('i_understand_changing_dns_can_interrupt_the_current_site_until_validation_finishes'), 'false', 'toggle', { inline_toggle: true }),
        ] : [], { save_label: connect ? t('connect_domain') : undefined, cancel_label: undefined, desktop_cancel: undefined,
          ...live ? { link_cards_before_fields: true as const, link_cards: [{ id: 'included-address', title: payload.included_address!.host, url: live, open_label: t('open'),
            copy_label: t('copy_link'), copied_label: t('copied'), copy_error: t('copy_failed_select_the_link') }] } : {},
          commit: { kind: 'submit_request', path: base, method: 'POST', base: { include_www: true } }, groups, rows, ...payload.domain_groups.length ? {} : { empty_title: payload.empty_title, empty_illustration: '/images/empty-states/domains.webp' } }) }
      }
      case 'preferences/localization': {
        const state = languages!
        const base = `/api/editor/organizations/${encodeURIComponent(settings.id)}/locales`
        if (!canWriteSettings) return { title: t('languages'), presentation: dashboardPresentation, fields: [], back_to: preferences,
          rows: state.languages.map(language => ({ id: `language-${language.locale}`, label: language.is_source ? t('value_1_default', { value_1: language.label }) : language.label,
            summary: language.is_source ? undefined : t(language.status === 'published' ? 'published' : 'draft') })) }
        const source = state.languages.find(language => language.is_source)
        const labelOf = new Map(state.languages.map(language => [language.locale, language.label]))
        const tasks = (state.progress ?? []).flatMap(progress => progress.opportunities.filter(item => item.total - item.completed > 0).map(item => ({ id: `${progress.locale}-${item.id}`, label: item.label, language: labelOf.get(progress.locale) ?? progress.locale, left: item.total - item.completed, to: item.path })))
        const groups = [...tasks.length ? [{ id: 'tasks', label: platformText(locale, 'cms.you_have_value_1_translation_value_2', { value_1: tasks.length, value_2: t(tasks.length === 1 ? 'task' : 'tasks') }) }] : [], { id: 'languages', label: tasks.length ? t('languages') : '' }, { id: 'add', label: t('add_a_language') }]
        const available = state.available_catalogs.filter(catalog => !labelOf.has(catalog.locale))
        return { title: t('languages'), presentation: dashboardPresentation, fields: [], back_to: preferences, groups,
          rows: [
            ...tasks.map(task => ({ id: `task-${task.id}`, label: task.label, summary: task.language, value_detail: String(task.left), to: task.to, group: 'tasks' })),
            ...source ? [{ id: `language-${source.locale}`, label: platformText(locale, 'cms.value_1_default', { value_1: source.label }), group: 'languages' }] : [],
            ...state.languages.filter(language => !language.is_source).flatMap((language): CatalogRow[] => {
              const path = `${base}/${encodeURIComponent(language.locale)}`
              const row = { id: `language-${language.locale}`, label: language.label, group: 'languages' }
              if (language.status === 'published') return [{ ...row, summary: t('published'), value_detail: t('hide'),
                action: { kind: 'request', label: t('hide_language'), requests: [{ path: `${path}/disable`, method: 'POST' }],
                  confirm: { title: t('hide_value_1', { value_1: language.label }), detail: t('its_translations_will_remain_saved_and_visitors_will_no_longer_see_them'), confirm_label: t('hide_language'), cancel_label: t('cancel') } } }]
              const remove = t('delete_value_1', { value_1: language.label })
              return [{ ...row, summary: t('draft'), value_detail: t('publish'),
                action: { kind: 'request', label: t('publish'), requests: [{ path: `${path}/publish`, method: 'POST' }] } },
              { ...row, id: `remove-${language.locale}`, label: remove, icon: 'i-lucide-trash-2',
                action: { kind: 'request', label: remove, requests: [{ path, method: 'DELETE' }],
                  confirm: { title: remove, detail: t('this_cannot_be_undone'), confirm_label: t('delete_permanently'), cancel_label: t('cancel') } } }]
            }),
            // Add a language is said once, over the languages that can be added, each with its plus.
            ...available.map(catalog => ({ id: `add-${catalog.locale}`, label: catalog.label, icon: 'i-lucide-plus', group: 'add',
              action: { kind: 'request' as const, label: catalog.label, requests: [{ path: `${base}/${encodeURIComponent(catalog.locale)}/add`, method: 'POST' as const }] } })),
          ] }
      }
      case 'brand/font': {
        const choices = organizationFontOptions(locale).filter(option => settings.font_choices.some(choice => choice.value === option.value))
        const template = settings.palette ? 'tenant' : 'platform'
        return form(t('website_font'), brand, [field('font_preset', t('website_font'), settings.font_preset, 'select', {
          choices: [...choices], choice_preview: { previews: Object.fromEntries(choices.map(({ value, label }) => [value, {
            document: '/api/dashboard/website/font-sample?' + new URLSearchParams({ font_preset: value, template }), caption: label,
          }])) },
        })])
      }
      case 'brand/announcement/visibility': return form(t('show_announcement'), announcementPath, [
        field('announcement.enabled', t('show_announcement'), String(announcement.enabled), 'toggle'),
        field('announcement.format', t('display_format'), announcementBase.announcement.format, 'radio', { visible_when: [{ field: 'announcement.enabled', values: ['true'] }],
          choices: [{ value: 'banner', label: t('top_banner'), description: t('a_bar_across_the_top_of_your_website') }, { value: 'modal', label: t('popup_modal'), description: t('a_centered_dialog_over_page_content') }] }),
        field('announcement.dismissible', t('stay_closed_once_a_visitor_closes_it'), String(announcement.dismissible), 'toggle', { visible_when: [{ field: 'announcement.enabled', values: ['true'] }] }),
      ], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
      case 'brand/announcement/headline': return form(t('headline'), announcementPath, [text('announcement.headline', t('headline'), announcement.headline, { max_length: 120, optional: true })], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
      case 'brand/announcement/description': return form(t('description_optional'), announcementPath, [field('announcement.description', t('description_optional'), announcement.description, 'textarea', { max_length: 500, optional: true, trim: true, empty_as_null: true })], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
      case 'brand/announcement/button': return form(t('button'), announcementPath, [
        text('announcement.cta_label', t('button_label'), announcement.cta_label, { optional: true, empty_as_null: true, placeholder: t('learn_more'), hint: t('optional') }),
        field('announcement.cta_url', t('button_url'), announcement.cta_url, 'url', { optional: true, trim: true, empty_as_null: true, placeholder: t('https_e98a62'), hint: t('optional') }),
      ], { commit: { ...settingsCommit, base: announcementBase, return_to: announcementPath } })
      case 'preferences/status': {
        const from = getQuery(event).from
        const back = openedFrom(slug, typeof from === 'string' ? from : undefined) ?? preferences
        const base = { presentation: dashboardPresentation, fields: [], rows: [], fit_sheet: true as const, back_to: back }
        if (settings.status === 'suspended') return { ...base, title: t('status'), lead: t('blawby_has_suspended_this_website_contact_support_to_restore_it') }
        if (!hasCompletedWebsiteSetup(settings)) {
          const draft = draftPlan!.read(extraRows[0]!)
          return { ...base, title: t('setup_not_finished'), lead: t('finish_setting_up_your_website_before_publishing'),
            rows: draft?.organization_id === settings.id && draft.status === 'active'
              ? [{ id: 'website-setup', label: t('account_continue_website_setup'), icon: 'i-lucide-arrow-right', to: `${WEBSITE_ONBOARDING_PATH}?${new URLSearchParams({ draft: draft.id })}` }] : [] }
        }
        const published = isPublicWebsite(settings)
        if (published && from === 'today') return { ...base, title: t('website'), redirect_to: back }
        return settingsDocument({ ...base,
          title: t(canWriteSettings ? published ? 'take_your_website_offline' : 'ready_to_publish_your_website' : 'status'),
          lead: t(published ? 'only_members_with_dashboard_access_or_a_preview_link_will_be_able' : 'anyone_can_visit_your_website_once_it_s_public'),
          save_label: t(published ? 'switch_to_draft' : 'make_public'), cancel_label: t('cancel'), allow_unchanged: true,
          commit: { kind: 'submit_request', path: settingsPath, method: 'PATCH', base: { status: published ? 'inactive' : 'active' }, return_to: back },
        }, published ? t('published') : t('draft'))
      }
      case 'preferences/currency': {
        const names = new Intl.DisplayNames([locale], { type: 'currency' })
        return form(t('choose_a_currency'), `${website}/preferences`, [field('default_currency', t('choose_a_currency'), settings.default_currency, 'radio',
          { choices: SETTINGS_CURRENCIES.map(code => ({ value: code, label: `${names.of(code)} · ${t(settingsCurrencySymbolKey(code))}` })) })])
      }
    }
    throw new HTTPError({ statusCode: 404, message: 'Website settings screen not found' })
  } }
}
