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
import { contentScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { platformText } from '~/shared/platform-locales'
import { ARTICLE_COLLECTIONS, ARTICLE_COLLECTION_SLUGS, isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { tenantPageBlockRegistry, transcriptDefaultLabel, type TenantPageBlock } from '~/utils/tenant-page-blocks'
import { ARTICLE_INSERTS, generatedExcerpt, hasArticleBody, type ArticleBlock } from '~/shared/article-blocks'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'

/** An article's settings, each opened from the article's settings menu as its own screen, in the menu's order. */
const ARTICLE_SETTINGS = ['category', 'excerpt', 'seo_keywords', 'publishing'] as const
type ArticleSetting = typeof ARTICLE_SETTINGS[number]
const SETTINGS: Record<ArticleSetting, { path: string; icon: string }> = {
  category: { path: 'category', icon: 'i-lucide-folder' }, excerpt: { path: 'excerpt', icon: 'i-lucide-text' },
  seo_keywords: { path: 'seo-keywords', icon: 'i-lucide-search' }, publishing: { path: 'publishing', icon: 'i-lucide-eye' },
}

type Post = Awaited<ReturnType<ReturnType<typeof prepareBlogPost>['read']>> & Record<string, unknown>
type ListedPost = { id: string; title: string; status: 'draft' | 'published'; visibility: 'listed' | 'unlisted'; collection?: string | null; published_at: string | null; updated_at: string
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
    const status = filter === 'draft' || filter === 'published' ? filter : null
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
  const saved = creating ? null : prepareBlogPost(postId, websiteEditorOrganization)
  const collections = ARTICLE_COLLECTION_SLUGS
  const categories = collections.map(collection => articleCategoriesQuery(websiteEditorOrganization, collection))
  return { slug, statements: [...saved?.queries ?? [], ...categories, siteAuthorsQuery(websiteEditorOrganization)], read: async ({ env, organization, rows }) => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const post = saved ? await saved.read(rows.slice(0, saved.queries.length), env) as Post : null
    const offset = saved?.queries.length ?? 0
    const trees = Object.fromEntries(collections.map((value, index) => [value, readArticleCategories(rows[offset + index]!.results)]))
    const collection = (post?.collection as ArticleCollection | null | undefined) ?? collectionParam ?? 'blog'
    const authors = rows.at(-1)!.results as Array<{ id: string; name: string }>
    const setting = one('article_field')
    if (setting) {
      if (!post || !ARTICLE_SETTINGS.includes(setting as ArticleSetting)) throw new HTTPError({ statusCode: 404, message: 'Article setting not found' })
      return articleSettingDocument(event, slug, organization, post, collectionParam, setting as ArticleSetting, trees, collection)
    }
    return articleDocument(event, slug, organization, postId, collectionParam, post, trees, collection, env, authors)
  } }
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
  const filters = [['all', t('all')], ['draft', t('drafts')], ['published', t('live')], ...platform ? ARTICLE_COLLECTION_SLUGS.map(value => [value, ARTICLE_COLLECTIONS[value].label]) : []]
    .map(([value, label]) => ({ value: value!, label: label!, to: `${base}${value === 'all' ? '' : `?${new URLSearchParams({ filter: value! })}`}`, document: screen(value === 'all' ? {} : { filter: value! }) }))
  const article = (id: string) => ({ to: `${base}/${encodeURIComponent(id)}`, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'article', { post_id: id }) } })
  const addTail = collection ? `?${new URLSearchParams({ collection })}` : ''
  // Categories sit beside Add in the header; each article is its cover, its title and state, who wrote it and where it is filed, then when it was published and last updated.
  return { title: t('blog'), presentation: dashboardPresentation, fields: [], groups: [{ id: 'main', label: '' }], image_size: 64,
    filters, filter_label: t('post_status'), active_filter: filter ?? 'all',
    empty_title: t('no_posts_yet'), empty_illustration: '/images/empty-states/articles.webp',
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
          lines: [[...post.published_at ? [t('published_value_1', { value_1: date(post.published_at) })] : [], t('updated_value_1', { value_1: date(post.updated_at) })].join(' · ')],
          // The draft state and the visibility are each their own label: a draft says so, a live article says whether it is listed.
          badge: post.status === 'draft' ? { label: t('draft'), tone: 'neutral' } : { label: post.visibility === 'unlisted' ? t('unlisted') : t('listed'), tone: post.visibility === 'unlisted' ? 'neutral' : 'success' },
          ...article(post.id) }
      }),
      ...page.page_info.next_cursor ? [{ id: 'more', group: 'main', label: t('load_more_posts'), to: `${base}?${new URLSearchParams({ ...filter ? { filter } : {}, cursor: page.page_info.next_cursor })}`,
        document: screen({ ...filter ? { filter } : {}, cursor: page.page_info.next_cursor }) }] : [],
    ] }
}

/** One article on its writing canvas: its author, then its title, excerpt, cover and blocks as they read. A new one, with no screens of its own yet, is filed here too. */
function articleDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, postId: string, collectionParam: ArticleCollection | null,
  post: Post | null, trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection, env: MemberResources['env'], authors: Array<{ id: string; name: string }>): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/website/blog`
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog`
  const registry = tenantPageBlockRegistry(locale)
  const here = `${base}/${encodeURIComponent(postId)}`
  const kept: Record<string, string> = collectionParam ? { collection: collectionParam } : {}
  const tail = (extra: Record<string, string>, path = here) => {
    const query = new URLSearchParams({ ...kept, ...extra })
    return query.size ? `${path}?${query}` : path
  }
  const blocks = (post?.content_document?.blocks ?? []) as unknown as ArticleBlock[]

  const fields: CatalogField[] = [
    ...post ? [] : [...settingFields(locale, null, 'category', trees, collection, slug), ...settingFields(locale, null, 'seo_keywords', trees, collection, slug)],
    { key: 'site_author_id', label: t('authoring_author'), kind: 'select', value: String(post?.site_author_id ?? ''), optional: true, empty_as_null: true,
      choices: [{ value: '', label: t('no_author') }, ...authors.map(person => ({ value: person.id, label: person.name }))],
      add_choice: { path: `${api}/authors`, label: t('add_author'), name_label: t('author_name'), response_key: 'author', max_length: 200 } },
    { key: 'title', label: t('title'), kind: 'text', value: post?.title ?? '', trim: true },
    { key: 'content_blocks', label: t('article_body'), kind: 'article_blocks', value: JSON.stringify(blocks.map(({ id, parent_block_id, type, level, data, media }): ArticleBlock => ({ id, ...parent_block_id ? { parent_block_id } : {}, type, level, data, ...media ? { media } : {} }))), optional: true,
      upload: { ...photoUpload(locale, organization.id), choose_label: t('add_photo') },
      article_blocks: {
        title_field: 'title', title_label: t('authoring_post_title'), excerpt: post?.excerpt || null, colors: post?.editor_colors ?? null,
        block_labels: Object.fromEntries(Object.entries(registry).map(([type, block]) => [type, block.label])),
        inserts: ARTICLE_INSERTS.map(type => ({ value: type, label: registry[type].label, icon: registry[type].icon })),
        subscribe_fields: Object.entries(registry.subscribe.fields).map(([key, field]) => ({ key, label: field.label })),
        rich_text: richTextLabels(locale), placeholder: t('start_writing_in_markdown'), today: localDateAt(new Date(), organization.timezone), transcript_label: transcriptDefaultLabel(locale),
        labels: { add_cover: t('content_1_add_a_cover_photo', { content_1: '' }).trim(), choose_cover: t('authoring_choose_a_cover_photo'), choose_image: t('authoring_choose_an_image'), remove_image: t('remove_photo'),
          photo_not_ready: t('this_photo_is_not_ready_yet'), caption: t('caption'),
          open_inserts: t('authoring_insert_an_image_video_question_list_how_to_call_to_action_newsletter_signup_divider_or_transcript'), close_inserts: t('authoring_close_the_insert_menu'), remove_block: t('authoring_remove_block'),
          paste_video: t('authoring_paste_a_youtube_link'), video_link: t('authoring_youtube_link'), video_title: platformText(locale, 'cms_metadata.registry.video_title_ff9a99'), upload_date: t('authoring_upload_date'),
          upload_date_notice: t('authoring_add_the_upload_date_so_search_engines_can_show_this_video'), duration: t('duration'), incomplete_video: t('finish_the_video_block_it_needs_a_youtube_link_and_a_title'),
          faq_title: t('authoring_questions_come_from_q_amp_a'), faq_detail: t('authoring_this_block_lists_the_published_q_amp_a_records_for_this_article_add_or_edit_questions_in_the_site_s_q_amp_a_manager'),
          step_name: t('step_name'), step_text: t('authoring_instructions_optional'), step_text_label: t('authoring_step_instructions'), remove_step: t('authoring_remove_step'), add_step: t('authoring_add_step'),
          callout_title: t('title'), callout_body: t('message'), cta_title: t('authoring_what_do_you_want_the_reader_to_do'), cta_detail: t('authoring_supporting_line_optional'), button_text: t('button_text'), button_link: t('button_url'),
          transcript_name: t('authoring_transcript_label'), transcript_text: t('authoring_paste_the_video_s_transcript'),
          missing_image: t('article_section_needs_a_photo'), missing_transcript: t('article_section_needs_a_transcript'), missing_heading: t('article_section_needs_a_heading'), missing_step: t('article_steps_need_names'),
          invalid_duration: t('article_length_format'), invalid_link: t('enter_a_valid_link'), refused_section: t('article_section_could_not_be_saved') },
      } },
  ]

  const previewOrigin = organization.subdomain ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: organization.subdomain, canonicalDomain: organization.public_url,
  }) : null
  const previewPath = post?.preview_url ?? post?.public_path
  const view = previewOrigin && typeof previewPath === 'string' ? new URL(previewPath, previewOrigin).href : null
  const settingRow = (setting: ArticleSetting, label: string) => ({ id: `setting-${setting}`, label, icon: SETTINGS[setting].icon, to: tail({}, `${here}/${SETTINGS[setting].path}`), document: { kind: 'catalog_screen' as const,
    endpoint: contentScreenEndpoint(slug, 'article', { post_id: postId, ...kept, article_field: setting }) } })

  return { title: post ? t('article') : t('new_article'), presentation: dashboardPresentation, fields,
    groups: [{ id: 'main', label: '' }],
    rows: post ? [{ id: 'delete', group: 'main', label: t('delete_article'), status: 'error',
      action: { kind: 'request', label: t('delete_article'), return_to: base, requests: [{ path: `${api}/${encodeURIComponent(postId)}`, method: 'DELETE' }],
        confirm: { title: t('delete_article'), detail: post.title, confirm_label: t('delete_article'), cancel_label: t('cancel') } } }] : [],
    save_in_header: true, require_valid_save: true, save_label: post ? t('save') : t('save_draft'),
    save_status: { saving: t('saving'), failed: t('save_failed'), conflict: t('conflict_reload_to_reconcile'), unsaved: post ? t('unsaved_changes') : t('draft_not_saved'), saved: post ? t('saved') : t('draft_not_saved'), changed: t('article_changed_by_someone_else'), refused: t('article_could_not_be_saved') },
    ...post ? {} : { error_messages: { ARTICLE_ALREADY_CREATED: t('draft_already_saved') }, publish: { label: t('publish'), save_key: 'publish', required_field: 'category_id' } },
    header_actions: [
      ...view ? [{ id: 'preview', label: t('preview'), icon: 'i-lucide-eye', to: tail({ editMode: 'preview', previewViewport: 'desktop' }) }] : [],
      ...post ? [{ id: 'settings', label: t('article_settings'), icon: 'i-lucide-ellipsis', menu: [
        settingRow('category', t('category_value_1', { value_1: post.category?.name ?? t('not_set') })), settingRow('excerpt', t('excerpt')), settingRow('seo_keywords', t('seo_keywords')),
        settingRow('publishing', t('visibility_value_1', { value_1: t(post.status !== 'published' ? 'draft' : post.visibility === 'unlisted' ? 'unlisted' : 'published') })),
      ] }] : []],
    commit: post
      ? { kind: 'submit_request', path: `${api}/${encodeURIComponent(postId)}`, method: 'PATCH', base: { updated_at: post.updated_at } }
      : { kind: 'submit_request', path: `${api}/posts`, method: 'POST', idempotency_key: 'idempotency_key', id_key: 'id', return_to: `${base}/{id}`, base: {} },
    ...post ? { preview: catalogPreview(locale, t('value_1_preview', { value_1: post.title || t('article') }), view, true),
      localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document' as const, resource_id: post.id, resource_label: post.title || t('article'),
        settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
        fields: [{ key: 'title', label: t('title'), source: post.title }, { key: 'summary', label: t('excerpt'), source: post.excerpt ?? null, multiline: true, rows: 4 },
          ...blocks.flatMap(block => articleTranslationFields(block as unknown as TenantPageBlock, locale).map(({ key, label, source }) => ({ key, label, source, multiline: true })))] } } : {} }
}

/** One of an article's settings: its collection and category, its excerpt, its search keywords, or where it is and who can find it. */
function articleSettingDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, post: Post, collectionParam: ArticleCollection | null, setting: ArticleSetting,
  trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const article = `/dashboard/${encodeURIComponent(slug)}/website/blog/${encodeURIComponent(post.id)}${collectionParam ? `?${new URLSearchParams({ collection: collectionParam })}` : ''}`
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog/${encodeURIComponent(post.id)}`
  // A draft's own screen of where it is found publishes it: what the fields say when it is saved is what the article becomes.
  const publishes = setting === 'publishing' && post.status !== 'published'
  const ready = Boolean(post.title.trim() && post.category && hasArticleBody((post.content_document?.blocks ?? []) as unknown as ArticleBlock[]))
  return { title: t(setting === 'publishing' ? 'visibility' : setting), presentation: dashboardPresentation, back_to: article, fields: settingFields(locale, post, setting, trees, collection, slug), rows: [],
    save_label: publishes ? t('publish') : t('save'), cancel_label: t('cancel'), allow_unchanged: publishes, error_messages: { SLUG_IN_USE: t('custom_link_taken'), ARTICLE_CHANGED: t('article_changed_by_someone_else') }, desktop_cancel: true, require_valid_save: true, required_label: t('this_field_is_required'),
    ...publishes ? { lead: t('saving_here_publishes_the_article_now_nothing_is_published_later_on_its'),
      publish: { with_save: true as const, ...ready ? {} : { disabled: true as const }, label: t('publish'), path: `${api}/publish`, id_key: 'post.id', revision_key: 'post.updated_at' } } : {},
    commit: { kind: 'submit_request', path: api, method: 'PATCH', base: { updated_at: post.updated_at }, return_to: article, refresh_on_refusal: ['ARTICLE_CHANGED'] } }
}

/** The fields of an article's setting, as its own screen edits them and as a new article, which has no screens of its own yet, carries the ones it is filed by. */
function settingFields(locale: string, post: Post | null, setting: ArticleSetting, trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection, slug: string): CatalogField[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  if (setting === 'category') {
    const tree = Object.values(trees).flat()
    const byId = new Map(tree.map(category => [category.id, category]))
    const trail = (id: string | null): string[] => { const category = id ? byId.get(id) : undefined; return category ? [...trail(category.parent_id), category.name] : [] }
    return [
      { key: 'collection', label: t('collection'), kind: 'select', value: collection, clears: ['category_id'],
        choices: Object.keys(trees).map(value => ({ value, label: t(value === 'blog' ? 'blog' : 'documentation') })) },
      // A new article may be saved unfiled. A saved article's category can be changed but not removed, and moving it to the other collection means choosing one there,
      // so on its own screen the category is required and a collection change clears it until one is chosen.
      { key: 'category_id', label: t('category'), kind: 'select', value: post?.category?.id ?? '', placeholder: t(trees[collection]!.length ? 'choose_a_category' : 'no_categories_yet'),
        manage_link: { label: t('manage_categories'), to: `/dashboard/${encodeURIComponent(slug)}/website/blog/categories?${new URLSearchParams({ collection })}`, ...post ? {} : { new_tab: t('manage_categories_opens_in_a_new_tab') } },
        ...post ? {} : { optional: true, omit_empty: true, description: t('choose_a_category_before_publishing') },
        choices_by_field: { field: 'collection', values: Object.fromEntries(Object.entries(trees).map(([value, categories]) => [value, categories.map(category => category.id)])) },
        choices: tree.map(category => ({ value: category.id, label: trail(category.id).join(' › ') })) },
    ]
  }
  if (setting === 'excerpt') return [{ key: 'excerpt', label: t('excerpt'), kind: 'textarea', value: post?.excerpt ?? '', optional: true, trim: true, text_editor: {},
    placeholder: generatedExcerpt((post?.content_document?.blocks ?? []) as unknown as ArticleBlock[]) }]
  if (setting === 'seo_keywords') return [{ key: 'seo_keywords', label: t('seo_keywords'), kind: post ? 'textarea' : 'text', value: post?.seo_keywords ?? '', optional: true, trim: true, max_length: 500, ...post ? { text_editor: {} } : {} }]
  return [
    { key: 'slug', label: t('url_slug'), kind: 'text', value: String(post!.slug ?? ''), trim: true, ...post!.status === 'published' ? { description: t('changing_the_slug_of_a_published_article_creates_a_redirect') } : {} },
    { key: 'visibility', label: t('visibility'), kind: 'select', value: String(post!.visibility), choices: [{ value: 'listed', label: t('listed') }, { value: 'unlisted', label: t('unlisted') }],
      description: { listed: t('appears_in_the_blog_search_feeds_and_the_sitemap'), unlisted: t('anyone_with_the_link_can_read_it_it_stays_out_of_the') } },
  ]
}
