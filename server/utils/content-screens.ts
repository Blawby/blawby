import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { prepareTenantPages } from '~/server/utils/content/pages'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareDashboardQa } from '~/server/utils/location-qa'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, isOrganizationWideRole } from '~/server/utils/member-access'
import { contentScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument, type ContentLeaf } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { QaRow } from '~/utils/organization-qa'

const GENERAL = 'general'

/** The website's written content — questions and answers, reviews, jobs, posts — as lists of rows and one form per record. */
export async function readContentScreen(event: H3Event, slug: string, leaf: string): Promise<CatalogScreenDocument> {
  if (leaf === 'qa' || leaf === 'qa-record') return readQaScreen(event, slug, leaf)
  throw new HTTPError({ statusCode: 404, message: 'Page not found' })
}

async function readQaScreen(event: H3Event, slug: string, leaf: ContentLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const query = getQuery(event)
  const locationId = typeof query.location_id === 'string' && query.location_id ? query.location_id : null
  const rawPath = typeof query.page_path === 'string' ? query.page_path : null
  if (rawPath !== null && (locationId || !rawPath.startsWith('/') || rawPath.startsWith('//'))) throw new HTTPError({ statusCode: 400, message: 'Choose one page for these questions' })
  const qa = prepareDashboardQa(locationId, { ...(rawPath ? { page_path: rawPath } : {}), ...(locationId ? {} : { scopes: '1' }) })
  const pages = prepareTenantPages({ sql: BATCH_VIEWER.organization })
  const { rows, organization } = await readDashboardMemberResources(event, { slug }, [...qa.queries, ...locationId ? [] : pages.queries])
  if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
  const read = qa.read(rows.slice(0, qa.queries.length)) as { qa: QaRow[]; page_scopes?: Array<{ page_path: string }> }
  const scope = new URLSearchParams({ ...(locationId ? { location_id: locationId } : {}), ...(rawPath ? { page_path: rawPath } : {}) })
  const tail = scope.size ? `?${scope}` : ''
  const base = `/dashboard/${encodeURIComponent(slug)}/website/qa`
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}${locationId ? `/locations/${encodeURIComponent(locationId)}` : ''}/qa`
  const params = (extra: Record<string, string> = {}) => ({ ...(locationId ? { location_id: locationId } : {}), ...(rawPath ? { page_path: rawPath } : {}), ...extra })
  const link = (to: string, target: ContentLeaf, extra: Record<string, string> = {}) => ({ to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, target, params(extra)) } })

  if (leaf === 'qa') {
    const filters = locationId ? [] : (() => {
      const scopes = new Map<string, string>([[GENERAL, t('whole_site')]])
      for (const page of pages.read(rows.slice(qa.queries.length), organization.id).pages) if (page.path && !scopes.has(page.path)) scopes.set(page.path, page.title || page.path)
      for (const entry of read.page_scopes ?? []) if (entry.page_path && !scopes.has(entry.page_path)) scopes.set(entry.page_path, entry.page_path)
      return [...scopes].map(([value, label]) => {
        const path = value === GENERAL ? null : value
        const to = `${base}${path ? `?${new URLSearchParams({ page_path: path })}` : ''}`
        return { value, label, to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'qa', path ? { page_path: path } : {}) } }
      })
    })()
    return { title: 'Q&A', presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }],
      ...(filters.length ? { filters, filter_label: t('q_a_page_scope'), active_filter: rawPath ?? GENERAL } : {}),
      empty_title: locationId ? t('no_q_a_yet') : t('no_site_q_a_yet'), empty_illustration: '/images/empty-states/questions.webp',
      header_action: { id: 'add', label: t('add_a_question'), icon: 'i-lucide-plus', ...link(`${base}/new${tail}`, 'qa-record', { qa_id: 'new' }) },
      rows: read.qa.map((row): CatalogRow => ({ id: row.id, group: 'main', label: row.question, summary: row.answer || t('no_answer_yet'),
        badge: { label: row.status === 'published' ? t('published') : t('draft'), tone: row.status === 'published' ? 'success' : 'neutral' },
        ...(row.upvote_count ? { value: t('value_1_upvotes', { value_1: row.upvote_count }) } : {}),
        ...link(`${base}/${encodeURIComponent(row.id)}${tail}`, 'qa-record', { qa_id: row.id }) })) }
  }

  const id = typeof query.qa_id === 'string' ? query.qa_id : ''
  const creating = id === 'new'
  const index = read.qa.findIndex(row => row.id === id)
  const row = index < 0 ? null : read.qa[index]!
  if (!creating && !row) throw new HTTPError({ statusCode: 404, message: 'Question not found' })
  const list = `${base}${tail}`
  const ownPath = creating ? rawPath : row!.page_path
  const move = (direction: -1 | 1): CatalogRow[] => {
    const neighbor = read.qa[index + direction]
    return row && neighbor ? [{ id: direction < 0 ? 'up' : 'down', label: t(direction < 0 ? 'move_up' : 'move_down'), action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), return_to: list,
      requests: [{ path: `${api}/reorder`, method: 'POST', body: { ...(locationId ? {} : { page_path: row.page_path }), updates: [{ id: row.id, sort_order: neighbor.sort_order }, { id: neighbor.id, sort_order: row.sort_order }] } }] } }] : []
  }
  const imported = row?.source === 'import'
  const fields: CatalogField[] = [
    { key: 'question', label: t('question'), kind: 'textarea', value: row?.question ?? '', trim: true, disabled: imported },
    { key: 'answer', label: t('answer'), kind: 'textarea', value: row?.answer ?? '', trim: true, optional: true, empty_as_null: true, disabled: imported },
    { key: 'status', label: t('status'), kind: 'radio', value: row?.status ?? 'published', choices: [{ value: 'published', label: t('published') }, { value: 'hidden', label: t('draft') }] },
  ]
  return { title: row?.question ?? t('add_a_question'), presentation: dashboardPresentation, back_to: list, fields, save_label: t('save'),
    commit: { kind: 'submit_request', path: creating ? api : `${api}/${encodeURIComponent(id)}`, method: creating ? 'POST' : 'PATCH', ...(locationId ? {} : { base: { page_path: ownPath } }), return_to: list },
    rows: [...move(-1), ...move(1), ...(row && !imported ? [{ id: 'remove', label: t('remove_question'), action: { kind: 'request' as const, label: t('remove_question'), return_to: list,
      requests: [{ path: `${api}/${encodeURIComponent(id)}${ownPath ? `?${new URLSearchParams({ page_path: ownPath })}` : ''}`, method: 'DELETE' as const }] } }] : [])],
    ...(row ? { localization: { organization_id: organization.id, resource_type: 'content_document' as const, resource_id: row.id, resource_label: row.question,
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      fields: [{ key: 'title', label: t('question'), source: row.question }, { key: 'summary', label: t('answer'), source: row.answer, multiline: true, rows: 4 }] } } : {}) }
}
