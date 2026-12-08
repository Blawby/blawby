import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { prepareTenantPages } from '~/server/utils/content/pages'
import { articleCategoriesQuery, readArticleCategories } from '~/server/utils/content/article-categories'
import { dashboardOrigin } from '~/server/utils/dashboard-notification-links'
import { mcpPageWindow } from '~/server/utils/mcp-pagination'
import { preparePostList } from '~/server/utils/post-management'
import { prepareSocialConnections, presentSocialConnections } from '~/server/utils/social-publication'
import { getCareerJob, listCareerJobs } from '~/server/domain/career-jobs'
import { readBlogScreen } from '~/server/utils/blog-screens'
import { readPageScreen } from '~/server/utils/page-screens'
import { readPostEditorScreen } from '~/server/utils/post-editor-screen'
import { readFormQuestionsScreen } from '~/server/utils/form-questions-screen'
import { prepareNewsletterDashboard } from '~/server/domain/newsletter'
import { cloudflareEnv } from '~/server/utils/api-response'
import { dashboardLocationQuery, getDashboardContext, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareDashboardQa } from '~/server/utils/location-qa'
import { prepareOrganizationReviews } from '~/server/utils/organization-reviews'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { assertRoleAllows, BATCH_VIEWER, isOrganizationWideRole } from '~/server/utils/member-access'
import { contentScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument, type ContentLeaf } from '~/shared/catalog-screen'
import { CAREER_EMPLOYMENT_TYPES, CAREER_JOB_SLUG_MAX_LENGTH, CAREER_WORKPLACE_TYPES, careerJobPath } from '~/shared/career-jobs'
import { ARTICLE_COLLECTIONS, ARTICLE_COLLECTION_SLUGS, isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { reviewCategories, REVIEW_SUBJECTS } from '~/shared/review-questions'
import { platformText } from '~/shared/platform-locales'
import { formatTimestamp } from '~/utils/timezone'
import type { QaRow } from '~/utils/organization-qa'

const GENERAL = 'general'

/** The website's written content — questions and answers, reviews, jobs, posts — as lists of rows and one form per record. */
export async function readContentScreen(event: H3Event, slug: string, leaf: string): Promise<CatalogScreenDocument> {
  if (leaf === 'qa' || leaf === 'qa-record') return readQaScreen(event, slug, leaf)
  if (leaf === 'reviews' || leaf === 'review') return readReviewsScreen(event, slug, leaf)
  if (leaf === 'careers' || leaf === 'career') return readCareersScreen(event, slug, leaf)
  if (leaf === 'categories' || leaf === 'category') return readCategoriesScreen(event, slug, leaf)
  if (leaf === 'posts') return readPostsScreen(event, slug)
  if (leaf === 'post') return readPostEditorScreen(event, slug)
  if (leaf === 'blog' || leaf === 'article') return readBlogScreen(event, slug, leaf)
  if (leaf === 'pages' || leaf === 'page' || leaf === 'section' || leaf === 'record') return readPageScreen(event, slug, leaf)
  if (leaf === 'newsletter') return readNewsletterScreen(event, slug)
  if (leaf === 'questions' || leaf === 'question' || leaf === 'questions-copy') return readFormQuestionsScreen(event, slug, leaf)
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
      header_actions: [{ id: 'add', label: t('add_a_question'), icon: 'i-lucide-plus', ...link(`${base}/new${tail}`, 'qa-record', { qa_id: 'new' }) }],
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
    ...(row ? { localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document' as const, resource_id: row.id, resource_label: row.question,
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      fields: [{ key: 'title', label: t('question'), source: row.question }, { key: 'summary', label: t('answer'), source: row.answer, multiline: true, rows: 4 }] } } : {}) }
}

type ReviewRow = {
  id: string; author_name: string; rating: number; title: string | null; content: string | null; private_feedback: string | null
  status: 'pending' | 'approved' | 'rejected' | 'private'; created_at: string; category_ratings?: Array<{ category: string; rating: number }>
}

/** What guests wrote about the business: a list, and one record whose only decision is publish or draft. */
async function readReviewsScreen(event: H3Event, slug: string, leaf: ContentLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const query = getQuery(event)
  const locationId = typeof query.location_id === 'string' && query.location_id ? query.location_id : null
  const plan = prepareOrganizationReviews({ sql: BATCH_VIEWER.organization }, locationId ? { locationId } : {})
  const { rows, organization } = await readDashboardMemberResources(event, { slug }, plan.queries)
  if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
  const reviews = plan.read(rows, organization.id) as unknown as ReviewRow[]
  const base = `/dashboard/${encodeURIComponent(slug)}/website/reviews`
  const tail = locationId ? `?${new URLSearchParams({ location_id: locationId })}` : ''
  const statusLabel = (status: ReviewRow['status']) => t(status === 'approved' ? 'published' : status === 'rejected' ? 'draft' : status)
  const tone = (status: ReviewRow['status']) => status === 'approved' ? 'success' as const : status === 'pending' ? 'warning' as const : 'neutral' as const

  if (leaf === 'reviews') {
    return { title: t('reviews'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }],
      empty_title: t('no_reviews_yet'), empty_illustration: '/images/empty-states/reviews.webp',
      rows: reviews.map((row): CatalogRow => ({ id: row.id, group: 'main', label: row.author_name,
        summary: [row.title, row.content ?? (row.private_feedback ? t('private_feedback') : t('rating_only'))].filter(Boolean).join(' · '),
        badge: { label: statusLabel(row.status), tone: tone(row.status) }, value: t('value_1_stars', { value_1: row.rating }),
        to: `${base}/${encodeURIComponent(row.id)}${tail}`,
        document: { kind: 'catalog_screen', endpoint: contentScreenEndpoint(slug, 'review', { ...(locationId ? { location_id: locationId } : {}), review_id: row.id }) } })) }
  }

  const id = typeof query.review_id === 'string' ? query.review_id : ''
  const review = reviews.find(row => row.id === id)
  if (!review) throw new HTTPError({ statusCode: 404, message: t('review_not_found') })
  const questions = REVIEW_SUBJECTS.flatMap(subject => [...reviewCategories(locale)[subject]])
  const categories = (review.category_ratings ?? []).map(rating => {
    const question = questions.find(entry => entry.key === rating.category)
    if (!question) throw new Error(`Unknown review category: ${rating.category}`)
    return `${question.label} ${rating.rating}`
  })
  const group = (row: CatalogRow): CatalogRow => ({ ...row, group: 'main' })
  const publishable = review.status !== 'private'
  return { title: t('review_from_value_1', { value_1: review.author_name }), presentation: dashboardPresentation, back_to: `${base}${tail}`,
    lead: t('value_1_stars', { value_1: review.rating }), groups: [{ id: 'main', label: '' }],
    fields: publishable ? [{ key: 'status', label: t('status'), hint: t('a_published_review_appears_on_your_site_a_draft_review_is_hidden'), kind: 'radio', value: review.status === 'pending' ? '' : review.status,
      choices: [{ value: 'approved', label: t('published'), description: t('shown_on_your_site') }, { value: 'rejected', label: t('draft'), description: t('hidden_from_your_site') }] }] : [],
    ...(publishable ? { save_label: t('save'), commit: { kind: 'submit_request' as const, path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/reviews/${encodeURIComponent(review.id)}`, method: 'PATCH' as const, return_to: `${base}${tail}` } } : {}),
    rows: [
      ...(review.title ? [group({ id: 'title', label: review.title })] : []),
      ...(review.content ? [group({ id: 'content', label: review.content })] : []),
      ...(categories.length ? [group({ id: 'categories', label: categories.join(' · ') })] : []),
      ...(review.private_feedback ? [group({ id: 'private', label: t('private_feedback'), summary: review.private_feedback })] : []),
      ...(publishable ? [] : [group({ id: 'private_note', label: t('the_guest_shared_this_privately_so_it_can_t_be_published') })]),
    ] }
}

/** Job listings: a list, and one form per job with publish, close and view rows. */
async function readCareersScreen(event: H3Event, slug: string, leaf: ContentLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { db, organization } = await getDashboardContext(event, { organizationSlug: slug })
  await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['read'] } })
  const base = `/dashboard/${encodeURIComponent(slug)}/website/careers`
  const org = `?${new URLSearchParams({ org: slug })}`
  const api = '/api/dashboard/career-jobs'
  const link = (to: string, target: ContentLeaf, extra: Record<string, string> = {}) => ({ to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, target, extra) } })
  const statusLabel = (status: string) => t(status === 'published' ? 'published' : status === 'closed' ? 'closed' : 'draft')
  const employment = Object.fromEntries(CAREER_EMPLOYMENT_TYPES.map(type => [type, t(type)]))
  const workplace = Object.fromEntries(CAREER_WORKPLACE_TYPES.map(type => [type, t(type)]))

  if (leaf === 'careers') {
    const jobs = await listCareerJobs(db, organization.id)
    return { title: t('careers'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }],
      empty_title: t('no_jobs_yet'), empty_illustration: '/images/empty-states/pages.webp',
      header_actions: [{ id: 'add', label: t('add_a_job'), icon: 'i-lucide-plus', ...link(`${base}/new`, 'career', { job_id: 'new' }) }],
      rows: jobs.map((job): CatalogRow => ({ id: job.id, group: 'main', label: job.title, summary: `${job.location || workplace[job.workplace_type]} · ${employment[job.employment_type]}`,
        badge: { label: statusLabel(job.status), tone: job.status === 'published' ? 'success' : 'neutral' }, ...link(`${base}/${encodeURIComponent(job.id)}`, 'career', { job_id: job.id }) })) }
  }

  const query = getQuery(event)
  const id = typeof query.job_id === 'string' ? query.job_id : ''
  const creating = id === 'new'
  const job = creating ? null : await getCareerJob(db, { organizationId: organization.id, jobId: id })
  if (!creating && !job) throw new HTTPError({ statusCode: 404, message: 'Job not found' })
  if (!creating) await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['update'] } })
  const choices = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }))
  const status = (next: 'published' | 'closed'): CatalogRow => ({ id: next, label: t(next === 'closed' ? 'close_listing' : job!.status === 'closed' ? 'reopen_listing' : 'publish_listing'),
    action: { kind: 'request', label: t(next === 'closed' ? 'close_listing' : job!.status === 'closed' ? 'reopen_listing' : 'publish_listing'), return_to: base,
      requests: [{ path: `${api}/${encodeURIComponent(job!.id)}/status${org}`, method: 'PATCH', body: { updated_at: job!.updated_at, status: next } }] } })
  return { title: job?.title ?? t('add_a_job'), lead: t('create_a_clear_role_listing_applicants_will_contact_your_team_through_the_existing_inbox'), presentation: dashboardPresentation, back_to: base,
    fields: [
      { key: 'job.title', label: t('job_title'), kind: 'text', value: job?.title ?? '', trim: true, max_length: 150 },
      { key: 'job.slug', label: t('url_slug'), hint: t('your_public_listing_will_be_at_value_1', { value_1: careerJobPath(job?.slug || 'job-title') }), kind: 'text', value: job?.slug ?? '', trim: true, max_length: CAREER_JOB_SLUG_MAX_LENGTH },
      { key: 'job.summary', label: t('summary'), kind: 'textarea', value: job?.summary ?? '', trim: true, optional: true, empty_as_null: true, max_length: 500 },
      { key: 'job.location', label: t('location'), kind: 'text', value: job?.location ?? '', trim: true, optional: true, empty_as_null: true, max_length: 200 },
      { key: 'job.applicant_country', label: t('applicant_country'), hint: t('applicant_country_hint'), kind: 'text', value: job?.applicant_country ?? '', trim: true, optional: true, empty_as_null: true, max_length: 100 },
      { key: 'job.employment_type', label: t('employment_type'), kind: 'select', value: job?.employment_type ?? 'full_time', choices: choices(employment) },
      { key: 'job.workplace_type', label: t('workplace'), kind: 'select', value: job?.workplace_type ?? 'on_site', choices: choices(workplace) },
      { key: 'job.description', label: t('job_description'), kind: 'textarea', value: job?.description ?? '', trim: true, max_length: 30000 },
    ],
    save_label: creating ? t('save_draft') : t('save_changes'),
    commit: { kind: 'submit_request', path: creating ? `${api}${org}` : `${api}/${encodeURIComponent(id)}${org}`, method: creating ? 'POST' : 'PATCH', ...(job ? { base: { updated_at: job.updated_at } } : {}), return_to: base },
    rows: job ? [{ id: 'state', label: t('status'), summary: statusLabel(job.status) },
      ...(job.slug ? [status(job.status === 'published' ? 'closed' : 'published')] : []),
      ...(job.status === 'published' ? [{ id: 'view', label: t('view_public_listing'), external_url: `${new URL(event.req.url).origin}${careerJobPath(job.slug)}` }] : [])] : [] }
}

/** A collection's categories: its tree in the owner's order, and one form per category with move and remove rows. */
async function readCategoriesScreen(event: H3Event, slug: string, leaf: ContentLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const query = getQuery(event)
  if (query.collection !== undefined && !isArticleCollection(query.collection)) throw new HTTPError({ statusCode: 400, message: t('choose_an_article_collection') })
  const categoryId = typeof query.category_id === 'string' ? query.category_id : ''
  const selected = leaf === 'category' && categoryId
    ? { sql: `(SELECT collection FROM article_categories WHERE organization_id = ${BATCH_VIEWER.organization} AND id = ?)`, params: [categoryId] }
    : (query.collection ?? 'blog') as ArticleCollection
  const plan = articleCategoriesQuery({ sql: BATCH_VIEWER.organization }, selected)
  const { rows, organization } = await readDashboardMemberResources(event, { slug }, [plan])
  if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
  const categories = readArticleCategories(rows[0]!.results)
  const collection: ArticleCollection = categories[0]?.collection ?? (isArticleCollection(query.collection) ? query.collection : 'blog')
  const base = `/dashboard/${encodeURIComponent(slug)}/website/blog/categories`
  const tail = `?${new URLSearchParams({ collection })}`
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog/categories`
  const link = (to: string, target: ContentLeaf, extra: Record<string, string> = {}) => ({ to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, target, { collection, ...extra }) } })

  if (leaf === 'categories') {
    const depth = (id: string | null): number => id ? 1 + depth(categories.find(row => row.id === id)?.parent_id ?? null) : 0
    const filters = slug === 'platform' ? ARTICLE_COLLECTION_SLUGS.map(value => ({ value, label: ARTICLE_COLLECTIONS[value].label, to: `${base}?${new URLSearchParams({ collection: value })}`,
      document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'categories', { collection: value }) } })) : []
    return { title: t('categories'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }],
      ...(filters.length ? { filters, filter_label: t('collection'), active_filter: collection } : {}),
      empty_title: t('no_categories_yet'), empty_illustration: '/images/empty-states/collections.webp',
      header_actions: [{ id: 'add', label: t('add_a_category'), icon: 'i-lucide-plus', ...link(`${base}/new${tail}`, 'category', { category_id: 'new' }) }],
      rows: categories.map((row): CatalogRow => ({ id: row.id, group: 'main', label: `${'\u2003'.repeat(depth(row.parent_id))}${row.name}`,
        ...(row.updated_at ? { summary: t('updated_value_1', { value_1: formatTimestamp(row.updated_at, locale, 'UTC', { month: 'short', day: 'numeric', year: 'numeric' }) }) } : {}),
        ...link(`${base}/${encodeURIComponent(row.id)}${tail}`, 'category', { category_id: row.id }) })) }
  }

  const creating = categoryId === 'new'
  const category = creating ? null : categories.find(row => row.id === categoryId) ?? null
  if (!creating && !category) throw new HTTPError({ statusCode: 404, message: t('category_not_found') })
  const list = `${base}${tail}`
  const siblings = category ? categories.filter(row => row.parent_id === category.parent_id) : []
  const at = category ? siblings.findIndex(row => row.id === category.id) : -1
  const move = (direction: -1 | 1): CatalogRow[] => {
    if (!category || !siblings[at + direction]) return []
    const ids = siblings.map(row => row.id)
    ;[ids[at], ids[at + direction]] = [ids[at + direction]!, ids[at]!]
    return [{ id: direction < 0 ? 'up' : 'down', label: t(direction < 0 ? 'move_up' : 'move_down'), action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), return_to: list,
      requests: [{ path: `${api}/order`, method: 'PUT', body: { collection, parent_id: category.parent_id, category_ids: ids } }] } }]
  }
  // Under another category of the collection, or at the top; never under itself or anything beneath it.
  const excluded = new Set<string>(category ? [category.id] : [])
  for (let grew = true; grew;) {
    grew = false
    for (const row of categories) if (row.parent_id && excluded.has(row.parent_id) && !excluded.has(row.id)) { excluded.add(row.id); grew = true }
  }
  return { title: category?.name ?? t('new_category'), presentation: dashboardPresentation, back_to: list,
    fields: creating ? [{ key: 'name', label: t('name'), kind: 'text', value: '', trim: true }] : [
      { key: 'name', label: t('name'), kind: 'text', value: category!.name, trim: true },
      { key: 'description', label: t('description'), kind: 'textarea', value: category!.description ?? '', trim: true, optional: true, empty_as_null: true },
      { key: 'parent_id', label: t('parent'), kind: 'select', value: category!.parent_id ?? '', empty_as_null: true,
        choices: [{ value: '', label: t('top_level') }, ...categories.filter(row => !excluded.has(row.id)).map(row => ({ value: row.id, label: row.name }))] },
    ],
    save_label: creating ? t('create') : t('save'),
    commit: { kind: 'submit_request', path: creating ? api : `${api}/${encodeURIComponent(categoryId)}`, method: creating ? 'POST' : 'PATCH', ...(creating ? { base: { collection } } : {}), return_to: list },
    rows: category ? [...move(-1), ...move(1), { id: 'remove', label: t('remove_category'), action: { kind: 'request' as const, label: t('remove_category'), return_to: list,
      requests: [{ path: `${api}/${encodeURIComponent(categoryId)}`, method: 'DELETE' as const }] } }] : [],
    ...(category ? { localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'article_category' as const, resource_id: category.id, resource_label: category.name,
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      fields: [{ key: 'name', label: t('name'), source: category.name }, { key: 'description', label: t('description'), source: category.description, multiline: true }] } } : {}) }
}

/** The social posts, a page at a time and filtered by status, with the channels each is live on. */
async function readPostsScreen(event: H3Event, slug: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const query = getQuery(event)
  const locationId = typeof query.location_id === 'string' && query.location_id.trim() ? query.location_id.trim() : null
  const status = query.status === 'draft' || query.status === 'published' ? query.status : null
  const cursor = typeof query.cursor === 'string' && query.cursor ? query.cursor : undefined
  const { organization } = await getDashboardContext(event, { organizationSlug: slug })
  const resource = { resource: `posts:${organization.id}:${status ?? ''}:${locationId ?? ''}` }
  const list = preparePostList({ sql: BATCH_VIEWER.organization }, { status, locationId }, mcpPageWindow(cursor ? { cursor } : {}, resource), BATCH_VIEWER)
  const location = locationId ? dashboardLocationQuery({ id: locationId }, { sql: BATCH_VIEWER.organization }, BATCH_VIEWER) : null
  const connections = prepareSocialConnections({ sql: BATCH_VIEWER.organization }, location ? { query: `SELECT organization_id, id AS location_id FROM (${location.query})`, params: location.params } : undefined)
  const { env, rows } = await readDashboardMemberResources(event, { slug }, [...list.queries, ...connections.queries])
  const page = list.read(rows.slice(0, list.queries.length), resource)
  const base = `/dashboard/${encodeURIComponent(slug)}/website/posts`
  const params = (extra: Record<string, string> = {}) => ({ ...(locationId ? { location_id: locationId } : {}), ...extra })
  const tail = (extra: Record<string, string> = {}) => { const search = new URLSearchParams(params(extra)); return search.size ? `?${search}` : '' }
  const screen = (extra: Record<string, string> = {}) => ({ kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'posts', params(extra)) })
  const date = (iso: string) => formatTimestamp(iso, locale, 'UTC', { dateStyle: 'medium' })
  const channelName = (channel: string) => t(channel === 'facebook' ? 'facebook' : 'instagram')
  const filters = [['', t('all')], ['published', t('live')], ['draft', t('drafts')]].map(([value, label]) => ({ value: value || 'all', label: label!, to: `${base}${tail(value ? { status: value } : {})}`, document: screen(value ? { status: value } : {}) }))
  const empty = !page.posts.length
  const unconnected = empty ? presentSocialConnections(organization.id, { dashboardBase: dashboardOrigin(env, { orgSlug: organization.slug, locationSlug: null }) },
    connections.read(rows.slice(list.queries.length), organization.id)).channels.filter(channel => (channel.channel === 'facebook' || channel.channel === 'instagram') && !channel.connected) : []
  return { title: t('posts'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }, ...unconnected.length ? [{ id: 'connect', label: t('connect_your_social_accounts_to_publish_posts_from_here') }] : []],
    filters, filter_label: t('post_status'), active_filter: status ?? 'all', empty_group: 'main',
    empty_title: status === 'draft' ? t('no_drafts') : status === 'published' ? t('no_live_posts') : t('no_posts_yet'), empty_illustration: '/images/empty-states/articles.webp',
    header_actions: [{ id: 'add', label: t('write_a_post'), icon: 'i-lucide-plus', to: `${base}/new${tail()}` }],
    rows: [
      ...page.posts.map((post): CatalogRow => {
        const cover = post.media.find(entry => entry.slot === 'cover')?.thumbnail_url ?? null
        const live = post.publications.filter(item => item.state === 'published').map(item => channelName(item.channel))
        return { id: post.id, group: 'main', label: post.title?.trim() || t('no_headline'), ...(cover ? { image: cover } : {}),
          summary: post.status === 'published' ? post.published_at ? t('live_since_value_1', { value_1: date(post.published_at) }) : t('live') : t('draft_edited_value_1', { value_1: date(post.updated_at) }),
          lines: [post.author_name ? t('by_value_1', { value_1: post.author_name }) : '', live.length ? t('published_on_value_1', { value_1: live.join(', ') }) : ''].filter(Boolean),
          badge: post.status === 'draft' ? { label: t('draft'), tone: 'neutral' } : { label: t(post.visibility === 'unlisted' ? 'unlisted' : 'listed'), tone: post.visibility === 'unlisted' ? 'neutral' : 'success' },
          to: `${base}/${encodeURIComponent(post.id)}${tail()}` }
      }),
      ...(page.page_info.next_cursor ? [{ id: 'more', group: 'main', label: t('load_more_posts'), to: `${base}${tail({ ...(status ? { status } : {}), cursor: page.page_info.next_cursor })}`,
        document: screen({ ...(status ? { status } : {}), cursor: page.page_info.next_cursor }) }] : []),
      ...unconnected.map((channel): CatalogRow => ({ id: channel.channel, group: 'connect', label: t('connect_value_1', { value_1: channelName(channel.channel) }), external_url: channel.connect_url })),
    ] }
}

/** The newsletter: the sending address, then the domain's DNS records as Resend reports them and the verification check. */
async function readNewsletterScreen(event: H3Event, slug: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const plan = prepareNewsletterDashboard({ sql: BATCH_VIEWER.organization }, cloudflareEnv(event), event)
  const { organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  const newsletter = await plan.read(rows, organization)
  const path = `/api/dashboard/newsletter?${new URLSearchParams({ org: slug })}`
  const verified = newsletter.domain?.status === 'verified' && !newsletter.settings?.topic_id
  const group = (row: CatalogRow): CatalogRow => ({ ...row, group: 'main' })
  return { title: t('newsletter'), presentation: dashboardPresentation, groups: [{ id: 'main', label: '' }],
    fields: newsletter.can_configure ? [{ key: 'from_email', label: t('sender_email'), hint: t('verify_your_business_s_own_sending_domain_before_collecting_contacts_or_sending'), placeholder: t('news_yourbusiness_com'),
      kind: 'text', value: newsletter.settings?.from_email ?? '', trim: true }] : [],
    ...(newsletter.can_configure ? { save_label: t('save_sending_domain'), commit: { kind: 'submit_request' as const, path, method: 'POST' as const, base: { action: 'configure', revision: newsletter.settings?.revision ?? null } } } : {}),
    rows: [
      ...(newsletter.contacts !== null ? [group({ id: 'contacts', label: t('value_1_newsletter_contacts', { value_1: newsletter.contacts }), summary: t('includes_contacts_who_unsubscribed') })] : []),
      ...(newsletter.can_configure ? [] : [group({ id: 'owner', label: t('ask_the_business_owner_to_configure_the_newsletter_sending_domain') })]),
      ...(newsletter.domain ? [
        group({ id: 'domain', label: `${newsletter.domain.name} · ${newsletter.domain.status}` }),
        ...newsletter.domain.records.map((record): CatalogRow => group({ id: `${record.type}:${record.name}:${record.value}`, label: `${record.type} ${record.name}`, summary: record.value, copy_value: record.value, value: record.status,
          lines: [`${t('ttl')} ${record.ttl}`, ...('priority' in record && record.priority !== undefined ? [`${t('priority')} ${record.priority}`] : [])] })),
        ...(newsletter.can_configure && newsletter.settings ? [group({ id: 'verify', label: t(verified ? 'finish_newsletter_setup' : 'check_domain_verification'),
          action: { kind: 'request', label: t(verified ? 'finish_newsletter_setup' : 'check_domain_verification'), requests: [{ path, method: 'POST', body: { action: 'verify', revision: newsletter.settings.revision } }] } })] : []),
      ] : []),
    ] }
}
