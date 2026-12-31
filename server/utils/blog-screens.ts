import { publicationWallTime, type PublicationSchedule } from '~/server/domain/scheduled-publications'
import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { articleCategoriesQuery, readArticleCategories } from '~/server/utils/content/article-categories'
import { prepareBlogList, prepareBlogPost, siteAuthorsQuery } from '~/server/utils/content/publishing'
import { richTextLabels } from '~/server/utils/block-fields'
import { articleTranslationFields } from '~/server/utils/dashboard-localization'
import type { DashboardOrganizationRow, MemberPane } from '~/server/utils/dashboard-context'
import { catalogPreview } from '~/server/utils/dashboard-editor-resources'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { isOrganizationWideRole } from '~/server/utils/member-access'
import { mcpPageWindow } from '~/server/utils/mcp-pagination'
import { websiteEditorOrganization } from '~/server/utils/tenant-pages-api'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { contentScreenEndpoint } from '~/shared/catalog-routes'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { platformText } from '~/shared/platform-locales'
import { ARTICLE_COLLECTIONS, ARTICLE_COLLECTION_SLUGS, isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { tenantPageBlockRegistry, transcriptDefaultLabel, type TenantPageBlock } from '~/utils/tenant-page-blocks'
import { generatedExcerpt, hasArticleBody, type ArticleBlock, type ArticleInsert, type TextShape } from '~/shared/article-blocks'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'

/** An article's settings sheet, the check before it is published, and the editor each of their rows opens: `article_field` by the path each is at. */
const ARTICLE_SETTINGS = ['settings', 'publish', 'cover', 'visibility', 'slug', 'author', 'category', 'excerpt', 'seo-keywords', 'published-at'] as const
type ArticleSetting = typeof ARTICLE_SETTINGS[number]
type CategoryTrees = Record<string, ReturnType<typeof readArticleCategories>>
type Author = { id: string; name: string }

type Post = Awaited<ReturnType<ReturnType<typeof prepareBlogPost>['read']>> & Record<string, unknown> & {
  id: string; status: 'draft' | 'scheduled' | 'published'; published_at: string | null; publication_schedule: PublicationSchedule | null
}
type ListedPost = { id: string; title: string; status: 'draft' | 'published' | 'scheduled'; visibility: 'listed' | 'unlisted'; collection?: string | null; published_at: string | null; updated_at: string
  category?: { name: string } | null; author_name?: string | null; cover?: Parameters<typeof mediaStillUrl>[0] }

/**
 * The blog: a list of articles, and one article as its writing canvas, with each of its settings a screen of its own. Each screen's rows are read in its
 * one batch; `query` is the document's own: its filter, page and article.
 */
export function blogScreenPane(event: H3Event, slug: string, leaf: 'blog' | 'article', query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const one = (name: string) => typeof query[name] === 'string' && query[name] ? query[name] as string : null
  const collectionParam = one('collection')
  if (collectionParam !== null && !isArticleCollection(collectionParam)) throw new HTTPError({ statusCode: 400, message: 'Choose the blog or the docs' })

  if (leaf === 'blog') {
    const filter = one('filter')
    const collection = isArticleCollection(filter) ? filter : null
    const status = filter === 'draft' || filter === 'published' || filter === 'scheduled' ? filter : null
    const cursor = one('cursor')
    const resource = { resource: `blog-posts:${slug}:${filter ?? ''}` }
    const list = prepareBlogList(websiteEditorOrganization, status, mcpPageWindow({ ...collection ? { limit: 100 } : {}, ...cursor ? { cursor } : {} }, resource), collection)
    return { slug, statements: list.queries, read: async ({ organization, rows }) => {
      if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
      return blogListDocument(event, slug, organization, filter, collection, list.read(rows, resource))
    } }
  }

  const postId = one('post_id')
  if (!postId) throw new HTTPError({ statusCode: 400, message: 'An article is required' })
  const creating = postId === 'new'
  const setting = one('article_field') as ArticleSetting | null
  if (setting && (creating || !ARTICLE_SETTINGS.includes(setting))) throw new HTTPError({ statusCode: 404, message: 'Article setting not found' })
  const saved = creating ? null : prepareBlogPost(postId, websiteEditorOrganization)
  const extra = setting === 'category' ? ARTICLE_COLLECTION_SLUGS.map(collection => articleCategoriesQuery(websiteEditorOrganization, collection))
    : setting === 'author' ? [siteAuthorsQuery(websiteEditorOrganization)] : setting === 'settings' ? [articleLanguagesQuery(postId, websiteEditorOrganization)] : []
  return { slug, statements: [...saved?.queries ?? [], ...extra], read: async ({ env, organization, rows }) => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const post = saved ? await saved.read(rows.slice(0, saved.queries.length), env) as Post : null
    if (!setting || !post) return articleDocument(event, slug, organization, postId, collectionParam, post, env)
    const read = rows.slice(saved!.queries.length)
    const collection = (post.collection as ArticleCollection | null | undefined) ?? 'blog'
    if (setting === 'settings') return articleSettingsDocument(event, slug, organization, post, collection, env, read[0]!.results as ArticleLanguage[])
    if (setting === 'publish') return articlePublishDocument(event, slug, organization, post, collection)
    return articleSettingDocument(event, slug, organization, post, setting, one('from') === 'publish' ? 'publish' : 'settings', collection, {
      trees: setting === 'category' ? Object.fromEntries(ARTICLE_COLLECTION_SLUGS.map((value, index) => [value, readArticleCategories(read[index]!.results)])) : {},
      authors: setting === 'author' ? read[0]!.results as Author[] : [] })
  } }
}

type ArticleLanguage = { locale: string; is_source: number; translated: number }
/** The site's languages, and which of them the article is translated into. */
function articleLanguagesQuery(postId: string, organization: { sql: string }) {
  return { query: `SELECT l.locale, l.is_source, EXISTS (SELECT 1 FROM content_documents t WHERE t.root_id = ? AND t.row_role = 'representation' AND t.locale = l.locale) AS translated
    FROM organization_locales l WHERE l.organization_id = ${organization.sql} ORDER BY l.is_source DESC, l.locale`, params: [postId] }
}

/** The list of articles, a page at a time, filtered by status or, on Blawby's own site, by collection. */
function blogListDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, filter: string | null, collection: ArticleCollection | null,
  page: ReturnType<ReturnType<typeof prepareBlogList>['read']>): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const platform = slug === 'platform'
  const base = `/dashboard/${encodeURIComponent(slug)}/website/blog`
  const date = (iso: string) => formatTimestamp(iso, locale, organization.timezone, { month: 'short', day: 'numeric', year: 'numeric' })
  const screen = (extra: Record<string, string>) => ({ kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'blog', extra) })
  const filters = [['all', t('all')], ['draft', t('drafts')], ['published', t('live')], ['scheduled', t('scheduled')], ...platform ? ARTICLE_COLLECTION_SLUGS.map(value => [value, ARTICLE_COLLECTIONS[value].label]) : []]
    .map(([value, label]) => ({ value: value!, label: label!, to: `${base}${value === 'all' ? '' : `?${new URLSearchParams({ filter: value! })}`}`, document: screen(value === 'all' ? {} : { filter: value! }) }))
  const article = (id: string) => ({ to: `${base}/${encodeURIComponent(id)}`, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'article', { post_id: id }) } })
  const addTail = collection ? `?${new URLSearchParams({ collection })}` : ''
  // Categories sit beside Add in the header; each article is its cover, its title and state, who wrote it and where it is filed, then when it was published and last updated.
  return { title: t('blog'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }], image_size: 64,
    filters, filter_label: t('post_status'), active_filter: filter ?? 'all',
    empty_title: t(filter === 'scheduled' ? 'no_scheduled_publications' : 'no_posts_yet'), empty_illustration: '/images/empty-states/articles.webp',
    header_actions: [{ id: 'categories', label: t('categories'), icon: 'i-lucide-folder', to: `${base}/categories`,
      document: { kind: 'catalog_screen', endpoint: contentScreenEndpoint(slug, 'categories', collection ? { collection } : {}) } },
      { id: 'add', label: t('write_a_post'), icon: 'i-lucide-plus', to: `${base}/new${addTail}`,
      document: { kind: 'catalog_screen', endpoint: contentScreenEndpoint(slug, 'article', { post_id: 'new', ...collection ? { collection } : {} }) } }],
    rows: [
      ...(page.posts as unknown as ListedPost[]).map((post): CatalogRow => {
        const cover = mediaStillUrl(post.cover)
        return { id: post.id, group: 'main', label: post.title.trim() || t('untitled_post'), image: cover ?? null, icon: 'i-lucide-newspaper',
          summary: [post.author_name ? t('by_value_1', { value_1: post.author_name }) : '', post.collection && post.collection !== 'blog' ? ARTICLE_COLLECTIONS[post.collection as ArticleCollection]?.label : '',
            post.category?.name ?? t('no_category')].filter(Boolean).join(' · '),
          // Its state leads the line: a draft says so, a live article says whether it is listed.
          lines: [[t(post.status !== 'published' ? post.status : post.visibility === 'unlisted' ? 'unlisted' : 'listed'), ...post.published_at ? [post.status === 'published' ? t('published_value_1', { value_1: date(post.published_at) }) : date(post.published_at)] : [], t('updated_value_1', { value_1: date(post.updated_at) })].join(' · ')],
          ...article(post.id) }
      }),
      ...page.page_info.next_cursor ? [{ id: 'more', group: 'main', label: t('load_more_posts'), to: `${base}?${new URLSearchParams({ ...filter ? { filter } : {}, cursor: page.page_info.next_cursor })}`,
        document: screen({ ...filter ? { filter } : {}, cursor: page.page_info.next_cursor }) }] : [],
    ] }
}

const articleBlocksOf = (post: Post | null) => (post?.content_document?.blocks ?? []) as unknown as ArticleBlock[]
const articleApi = (organization: DashboardOrganizationRow) => `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog`
const articleBase = (slug: string) => `/dashboard/${encodeURIComponent(slug)}/website/blog`

/** The article's page as a guest reads it, or as its signed preview while it is not public. */
function articleView(organization: DashboardOrganizationRow, post: Post | null, env: MemberResources['env']) {
  const origin = organization.subdomain ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: organization.subdomain, canonicalDomain: organization.public_url,
  }) : null
  const path = post?.preview_url ?? post?.public_path
  return origin && typeof path === 'string' ? new URL(path, origin).href : null
}
const PREVIEW = '?editMode=preview&previewViewport=desktop'

/** One article as its page: its title and blocks as they read, under the editor's bar. Everything else about it is in its settings. */
function articleDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, postId: string, collectionParam: ArticleCollection | null, post: Post | null, env: MemberResources['env']): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const registry = tenantPageBlockRegistry(locale)
  const base = articleBase(slug), api = articleApi(organization)
  const here = `${base}/${post ? encodeURIComponent(postId) : '{id}'}`
  const blocks = articleBlocksOf(post)
  const published = post?.status === 'published'
  const view = articleView(organization, post, env)
  const insert = (value: ArticleInsert, icon: string, label: string) => ({ value, icon, label })
  const kept = (value: Exclude<ArticleInsert, TextShape>) => insert(value, registry[value].icon, registry[value].label)

  const fields: CatalogField[] = [
    { key: 'title', label: t('title'), kind: 'text', value: post?.title ?? '', trim: true },
    { key: 'blocks', label: t('article_body'), kind: 'article_blocks', value: JSON.stringify(blocks.map(({ id, parent_block_id, type, level, data, media }): ArticleBlock => ({ id, ...parent_block_id ? { parent_block_id } : {}, type, level, data, ...media ? { media } : {} }))), optional: true,
      upload: { ...photoUpload(locale, organization.id), choose_label: t('add_photo') },
      article_blocks: {
        title_field: 'title', title_label: t('authoring_post_title'), title_placeholder: t('add_title'),
        block_labels: Object.fromEntries(Object.entries(registry).map(([type, block]) => [type, block.label])),
        insert_groups: [
          { label: t('palette_text'), inserts: [insert('paragraph', 'i-lucide-pilcrow', t('paragraph')), kept('heading'), insert('how_to', registry.how_to.icon, t('steps')), insert('callout', 'i-lucide-info', registry.callout.label),
            insert('quote', 'i-lucide-quote', t('quote')), kept('faq'), insert('bulleted_list', 'i-lucide-list', t('bulleted_list')), insert('numbered_list', 'i-lucide-list-ordered', t('numbered_list')), kept('cta'), kept('subscribe'), kept('transcript')] },
          { label: t('media'), inserts: [insert('image', registry.image.icon, t('photo')), kept('gallery'), kept('video'), kept('divider')] },
        ],
        subscribe_fields: Object.entries(registry.subscribe.fields).map(([key, field]) => ({ key, label: field.label })),
        rich_text: richTextLabels(locale), placeholder: t('type_slash_to_choose_a_block'), today: localDateAt(new Date(), organization.timezone), transcript_label: transcriptDefaultLabel(locale),
        labels: { add_block: t('add_a_block'), close: t('close'), turn_into: t('turn_into'), more: t('more'), move_up: t('move_up'), move_down: t('move_down'),
          photo: t('photo'), photo_detail: t('upload_a_photo_or_choose_one_from_your_media_library'), upload: t('upload'), media_library: t('media_library'), remove_image: t('remove_photo'),
          photo_not_ready: t('this_photo_is_not_ready_yet'), caption: t('caption'), remove_block: t('authoring_remove_block'), duplicate: t('duplicate'),
          paste_video: t('authoring_paste_a_youtube_link'), video_link: t('authoring_youtube_link'), video_title: platformText(locale, 'cms_metadata.registry.video_title_ff9a99'), upload_date: t('authoring_upload_date'),
          upload_date_notice: t('authoring_add_the_upload_date_so_search_engines_can_show_this_video'), duration: t('duration'), incomplete_video: t('finish_the_video_block_it_needs_a_youtube_link_and_a_title'),
          faq_title: t('authoring_questions_come_from_q_amp_a'), faq_detail: t('authoring_this_block_lists_the_published_q_amp_a_records_for_this_article_add_or_edit_questions_in_the_site_s_q_amp_a_manager'),
          step_name: t('step_name'), step_text: t('authoring_instructions_optional'), step_text_label: t('authoring_step_instructions'), remove_step: t('authoring_remove_step'), add_step: t('authoring_add_step'),
          callout_title: t('title'), callout_body: t('message'), cta_title: t('authoring_what_do_you_want_the_reader_to_do'), cta_detail: t('authoring_supporting_line_optional'), button_text: t('button_text'), button_link: t('button_url'),
          transcript_name: t('authoring_transcript_label'), transcript_text: t('authoring_paste_the_video_s_transcript'),
          missing_image: t('article_section_needs_a_photo'), missing_callout: t('article_callout_needs_words'), missing_transcript: t('article_section_needs_a_transcript'), missing_heading: t('article_section_needs_a_heading'), missing_step: t('article_steps_need_names'),
          invalid_duration: t('article_length_format'), invalid_link: t('enter_a_valid_link'), missing_link: t('article_call_to_action_needs_a_link'), refused_section: t('article_section_could_not_be_saved') },
      } },
  ]

  return { title: post ? t('article') : t('new_article'), presentation: dashboardPresentation, fields, rows: [],
    editor_bar: { path: here, kind_label: t('article'), untitled_label: t('untitled_post'), insert_label: t('add_a_block'), undo_label: t('undo'), redo_label: t('redo'),
      settings: { label: t('article_settings'), to: `${here}/settings` },
      ...published ? {} : { publish: { label: t(post?.status === 'scheduled' ? 'scheduled' : 'publish'), to: `${here}/publish` } },
      ...view ? { preview: { label: t('preview'), to: here + PREVIEW } } : {} },
    save_in_header: true, require_valid_save: true, save_label: published ? t('save') : t('save_draft'),
    save_status: { saving: t('saving'), failed: t('save_failed'), conflict: t('article_someone_else_changed'), unsaved: post ? t('unsaved_changes') : t('draft_not_saved'), saved: post ? t('saved') : t('draft_not_saved'), changed: t('article_changed_by_someone_else'), refused: t('article_could_not_be_saved'),
      conflict_detail: t('article_keep_or_load'), keep: t('keep_my_version'), load: t('load_the_latest'), leave_title: t('article_save_before_leaving'), leave_detail: t('article_has_unsaved_changes'), discard: t('discard') },
    commit: post
      ? { kind: 'submit_request', path: `${api}/${encodeURIComponent(postId)}`, method: 'PATCH', base: { updated_at: post.updated_at } }
      : { kind: 'submit_request', path: `${api}/posts`, method: 'POST', idempotency_key: 'idempotency_key', id_key: 'id', resume: { code: 'ARTICLE_ALREADY_CREATED', path: `${api}/{id}` }, return_to: here, base: { collection: collectionParam ?? 'blog' } },
    ...post ? { preview: catalogPreview(locale, t('value_1_preview', { value_1: post.title || t('article') }), view, true),
      localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document' as const, resource_id: post.id, resource_label: post.title || t('article'), row_trigger: true,
        settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
        fields: [{ key: 'title', label: t('title'), source: post.title }, { key: 'summary', label: t('excerpt'), source: post.excerpt ?? null, multiline: true, rows: 4 },
          ...blocks.flatMap(block => articleTranslationFields(block as unknown as TenantPageBlock, locale).map(({ key, label, source }) => ({ key, label, source, multiline: true })))] } } : {} }
}

/** The rows an article's settings and the check before it is published share, each opening its editor and coming back to where it was opened. */
function articleRows(locale: string, slug: string, post: Post, collection: ArticleCollection, from: 'settings' | 'publish', timezone: string) {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const row = (setting: Exclude<ArticleSetting, 'settings'>, label: string, value: string, extra: Partial<CatalogRow> = {}): CatalogRow => {
    const back: Record<string, string> = from === 'publish' ? { from } : {}
    return { id: `setting-${setting}`, group: 'main', label, value, to: `${articleBase(slug)}/${encodeURIComponent(post.id)}/${setting}${from === 'publish' ? '?from=publish' : ''}`,
      document: { kind: 'catalog_screen', endpoint: contentScreenEndpoint(slug, 'article', { post_id: post.id, ...back, article_field: setting }) }, ...extra }
  }
  return { row,
    publishedAt: row('published-at', t('publication_date'), post.published_at ? formatTimestamp(post.published_at, locale, timezone) : t('not_set')),
    visibility: row('visibility', t('visibility'), t(post.visibility === 'unlisted' ? 'unlisted' : 'listed')),
    slug: row('slug', t('url_slug'), String(post.slug ?? '')),
    collection: row('category', t('collection'), t(collection === 'blog' ? 'blog' : 'documentation'), { id: 'setting-collection' }),
    category: row('category', t('category'), post.category?.name ?? t(from === 'publish' ? 'choose_a_category' : 'not_set'), from === 'publish' && !post.category ? { status: 'error' } : {}) }
}

/** Everything about an article that is not its writing, one row each. */
function articleSettingsDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, post: Post, collection: ArticleCollection, env: MemberResources['env'], languages: ArticleLanguage[]): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const here = `${articleBase(slug)}/${encodeURIComponent(post.id)}`
  const { row, ...rows } = articleRows(locale, slug, post, collection, 'settings', organization.timezone)
  const cover = post.cover ? mediaStillUrl(post.cover) ?? null : null
  const others = languages.filter(language => !language.is_source)
  const source = languages.find(language => language.is_source)
  if (!source) throw new Error(`Organization ${organization.id} has no source language`)
  const sourceName = new Intl.DisplayNames([locale], { type: 'language' }).of(source.locale)!
  return { title: t('article'), presentation: dashboardPresentation, fields: [], row_style: 'values', groups: [{ id: 'main', label: '' }], rows: [
    row('cover', t('cover_photo'), t(cover ? 'change' : 'add_photo'), { image: cover }),
    post.status === 'published' ? { id: 'status', group: 'main', label: t('status'), value: t('published') } : row('publish', t('status'), t(post.publication_schedule?.status === 'failed' ? 'failed' : post.status), { id: 'status' }),
    rows.publishedAt, rows.visibility,
    ...articleView(organization, post, env) ? [{ id: 'preview', group: 'main', label: t('preview'), value: t('open'), to: here + PREVIEW }] : [],
    rows.slug,
    row('author', t('authoring_author'), typeof post.author_name === 'string' && post.author_name ? post.author_name : t('no_author')),
    rows.collection, rows.category,
    row('excerpt', t('excerpt'), post.excerpt || t('not_set')),
    row('seo-keywords', t('seo_keywords'), typeof post.seo_keywords === 'string' && post.seo_keywords ? post.seo_keywords : t('not_set')),
    { id: 'languages', group: 'main', label: t('languages'), to: `${here}?editMode=translations`,
      value: others.length ? t('article_languages_translated', { language: sourceName, translated: others.filter(language => language.translated).length, total: others.length }) : sourceName },
    { id: 'delete', group: 'main', label: t('delete_article'), status: 'error',
      action: { kind: 'request', label: t('delete_article'), return_to: articleBase(slug), requests: [{ path: `${articleApi(organization)}/${encodeURIComponent(post.id)}`, method: 'DELETE' }],
        confirm: { title: t('delete_article'), detail: post.title, confirm_label: t('delete_article'), cancel_label: t('cancel') } } },
  ] }
}

/** The check before a draft is published: where it will be found, and what it still needs. */
function articlePublishDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, post: Post, collection: ArticleCollection): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const here = `${articleBase(slug)}/${encodeURIComponent(post.id)}`
  if (post.status === 'published') return { title: t('article'), presentation: dashboardPresentation, fields: [], rows: [], redirect_to: here }
  const rows = articleRows(locale, slug, post, collection, 'publish', organization.timezone)
  const schedule = post.publication_schedule as PublicationSchedule | null
  if (post.status === 'scheduled') return { title: t('scheduled'), presentation: dashboardPresentation, fields: [],
    groups: [{ id: 'main', label: '' }], row_style: 'values', rows: [rows.publishedAt,
      { id: 'publish-now', group: 'main', label: t('publish_now'),
        action: { kind: 'request', label: t('publish_now'), return_to: here,
          requests: [{ path: `${articleApi(organization)}/${encodeURIComponent(post.id)}/publish`, method: 'POST', body: { updated_at: post.updated_at } }] } },
      { id: 'cancel-schedule', group: 'main', label: t('cancel_publication_schedule'),
        action: { kind: 'request', label: t('cancel_publication_schedule'), return_to: here,
          requests: [{ path: `${articleApi(organization)}/${encodeURIComponent(post.id)}/publish`, method: 'POST', body: { updated_at: post.updated_at, cancel: true } }] } }],
  }
  const blocked = !post.category ? 'choose_a_category_before_publishing' : !hasArticleBody(articleBlocksOf(post)) ? 'article_needs_words_before_publishing' : undefined
  return { title: t('ready_to_publish'), presentation: dashboardPresentation, fields: [], row_style: 'values', fit_sheet: true, groups: [{ id: 'main', label: '' }],
    rows: [rows.visibility, rows.collection, rows.category, rows.slug, rows.publishedAt,
      ...schedule?.status === 'failed' ? (schedule.outcomes ?? []).map((item, index): CatalogRow => ({ id: `failure-${index}`, group: 'main', label: t('failed'), summary: item.message })) : []],
    save_label: t('publish'), cancel_label: t('cancel'), allow_unchanged: true, ...blocked ? { save_blocked: t(blocked) } : {}, error_messages: { ARTICLE_CHANGED: t('article_changed_by_someone_else') },
    commit: { kind: 'submit_request', path: `${articleApi(organization)}/${encodeURIComponent(post.id)}/publish`, method: 'POST', base: { updated_at: post.updated_at }, return_to: here, refresh_on_refusal: ['ARTICLE_CHANGED'] } }
}

/** One of an article's settings on its own, returning to the sheet it was opened from. */
function articleSettingDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, post: Post, setting: Exclude<ArticleSetting, 'settings' | 'publish'>, from: 'settings' | 'publish',
  collection: ArticleCollection, { trees, authors }: { trees: CategoryTrees; authors: Author[] }): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const back = `${articleBase(slug)}/${encodeURIComponent(post.id)}/${from}`
  const title = { cover: 'cover_photo', visibility: 'visibility', slug: 'url_slug', author: 'authoring_author', category: 'category', excerpt: 'excerpt', 'seo-keywords': 'seo_keywords', 'published-at': 'publication_date' }[setting]
  return { title: t(title), presentation: dashboardPresentation, back_to: back, fields: settingFields(locale, slug, organization, post, setting, collection, trees, authors), rows: [],
    save_label: t('save'), cancel_label: t('cancel'), error_messages: { SLUG_IN_USE: t('custom_link_taken'), ARTICLE_CHANGED: t('article_changed_by_someone_else') }, desktop_cancel: true, require_valid_save: true,
    commit: { kind: 'submit_request', path: `${articleApi(organization)}/${encodeURIComponent(post.id)}`, method: 'PATCH', base: { updated_at: post.updated_at }, return_to: back, refresh_on_refusal: ['ARTICLE_CHANGED'] } }
}

function settingFields(locale: string, slug: string, organization: DashboardOrganizationRow, post: Post, setting: Exclude<ArticleSetting, 'settings' | 'publish'>, collection: ArticleCollection, trees: CategoryTrees, authors: Author[]): CatalogField[] {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  if (setting === 'published-at') return [{ key: 'published_at', kind: 'datetime', label: t('publication_date'),
    value: publicationWallTime(post.published_at, organization.timezone), today: localDateAt(new Date(), organization.timezone),
    optional: post.status !== 'published' && post.status !== 'scheduled', empty_as_null: true }]
  if (setting === 'category') {
    const tree = Object.values(trees).flat()
    const byId = new Map(tree.map(category => [category.id, category]))
    const trail = (id: string | null): string[] => { const category = id ? byId.get(id) : undefined; return category ? [...trail(category.parent_id), category.name] : [] }
    return [
      { key: 'collection', label: t('collection'), kind: 'select', value: collection, clears: ['category_id'],
        choices: Object.keys(trees).map(value => ({ value, label: t(value === 'blog' ? 'blog' : 'documentation') })) },
      // A saved article's category can be changed but not removed, and moving it to the other collection means choosing one there, so a collection
      // change clears it until one is chosen.
      { key: 'category_id', label: t('category'), kind: 'select', value: post.category?.id ?? '', placeholder: t(trees[collection]!.length ? 'choose_a_category' : 'no_categories_yet'),
        manage_link: { label: t('manage_categories'), to: `${articleBase(slug)}/categories?${new URLSearchParams({ collection })}` },
        choices_by_field: { field: 'collection', values: Object.fromEntries(Object.entries(trees).map(([value, categories]) => [value, categories.map(category => category.id)])) },
        choices: tree.map(category => ({ value: category.id, label: trail(category.id).join(' › ') })) },
    ]
  }
  if (setting === 'cover') return [{ key: 'cover_asset_id', label: t('cover_photo'), hide_label: true, kind: 'upload', value: post.cover?.asset_id ?? '', display_url: post.cover?.public_url ?? null, optional: true, empty_as_null: true,
    upload: { ...photoUpload(locale, organization.id), choose_label: t('add_photo'), replace_label: t('change_photo') } }]
  if (setting === 'author') return [{ key: 'site_author_id', label: t('authoring_author'), kind: 'select', value: String(post.site_author_id ?? ''), optional: true, empty_as_null: true,
    choices: [{ value: '', label: t('no_author') }, ...authors.map(person => ({ value: person.id, label: person.name }))],
    add_choice: { path: `${articleApi(organization)}/authors`, label: t('add_author'), name_label: t('author_name'), response_key: 'author', max_length: 200 } }]
  if (setting === 'excerpt') return [{ key: 'excerpt', label: t('excerpt'), kind: 'textarea', value: post.excerpt ?? '', optional: true, trim: true, text_editor: {}, placeholder: generatedExcerpt(articleBlocksOf(post)) }]
  if (setting === 'seo-keywords') return [{ key: 'seo_keywords', label: t('seo_keywords'), kind: 'textarea', value: String(post.seo_keywords ?? ''), optional: true, trim: true, max_length: 500, text_editor: {} }]
  if (setting === 'slug') return [{ key: 'slug', label: t('url_slug'), kind: 'text', value: String(post.slug ?? ''), trim: true, ...post.status === 'published' ? { description: t('changing_the_slug_of_a_published_article_creates_a_redirect') } : {} }]
  return [{ key: 'visibility', label: t('visibility'), kind: 'select', value: String(post.visibility), choices: [{ value: 'listed', label: t('listed') }, { value: 'unlisted', label: t('unlisted') }],
    description: { listed: t('appears_in_the_blog_search_feeds_and_the_sitemap'), unlisted: t('anyone_with_the_link_can_read_it_it_stays_out_of_the') } }]
}
