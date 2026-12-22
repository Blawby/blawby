import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { articleCategoriesQuery, readArticleCategories } from '~/server/utils/content/article-categories'
import { prepareBlogList, prepareBlogPost, siteAuthorsQuery } from '~/server/utils/content/publishing'
import { blockFields, blockMediaSlots, requestBlock, type EditorBlock } from '~/server/utils/block-fields'
import { sectionText } from '~/server/utils/page-screens'
import type { DashboardOrganizationRow, MemberPane } from '~/server/utils/dashboard-context'
import { catalogPreview } from '~/server/utils/dashboard-editor-resources'
import type { BatchQuery } from '~/server/db'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { isOrganizationWideRole } from '~/server/utils/member-access'
import { mcpPageWindow } from '~/server/utils/mcp-pagination'
import { websiteEditorOrganization } from '~/server/utils/tenant-pages-api'
import { contentScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { platformText } from '~/shared/platform-locales'
import { ARTICLE_COLLECTIONS, ARTICLE_COLLECTION_SLUGS, isArticleCollection, type ArticleCollection } from '~/utils/article-collections'
import { tenantPageBlockRegistry } from '~/utils/tenant-page-blocks'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'

/** What each block type starts as, and the order the Add rows list them in. */
const NEW_BLOCKS: Record<string, EditorBlock> = {
  markdown: { type: 'markdown', data: { markdown: '', editor_mode: 'rich' } },
  heading: { type: 'heading', level: 2, data: { text: '' } },
  image: { type: 'image', data: { caption: '' }, media: [] },
  video: { type: 'video', data: { url: '', title: '', caption: '' } },
  faq: { type: 'faq', data: { source: 'page_qa' } },
  how_to: { type: 'how_to', data: { steps: [{ name: '', text: '' }] } },
  cta: { type: 'cta', data: { title: '', description: null, label: null, url: null } },
  subscribe: { type: 'subscribe', data: {} },
  divider: { type: 'divider', data: {} },
  transcript: { type: 'transcript', data: { label: null, markdown: '' } },
}

/** An article's settings, each opened from the article's settings menu as its own screen, in the menu's order. */
const ARTICLE_SETTINGS = ['category', 'seo_keywords', 'visibility'] as const
type ArticleSetting = typeof ARTICLE_SETTINGS[number]
const SETTING_PATHS: Record<ArticleSetting, string> = { category: 'category', seo_keywords: 'seo-keywords', visibility: 'visibility' }

type Post = Awaited<ReturnType<ReturnType<typeof prepareBlogPost>['read']>> & Record<string, unknown>
type ListedPost = { id: string; title: string; status: 'draft' | 'published'; visibility: 'listed' | 'unlisted'; collection?: string | null; published_at: string | null; updated_at: string
  category?: { name: string } | null; author_name?: string | null; cover?: Parameters<typeof mediaStillUrl>[0] }

/**
 * The blog: a list of articles, and one article as its title, its blocks, its filing and where it is published. Each screen's rows are read in its
 * one batch; `query` is the document's own: its filter, page and article.
 */
export function blogScreenPane(event: H3Event, slug: string, leaf: 'blog' | 'article', query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const platform = slug === 'platform'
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
  const resource = { resource: `blog-order:${slug}` }
  const siblings = saved && platform ? prepareBlogList(websiteEditorOrganization, null, mcpPageWindow({ limit: 100 }, resource), null) : null
  return { slug, statements: [...saved?.queries ?? [], ...categories, ...siblings?.queries ?? [], articleContextQuery()], read: async ({ env, organization, rows }) => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const post = saved ? await saved.read(rows.slice(0, saved.queries.length), env) as Post : null
    const offset = saved?.queries.length ?? 0
    const trees = Object.fromEntries(collections.map((value, index) => [value, readArticleCategories(rows[offset + index]!.results)]))
    const collection = (post?.collection as ArticleCollection | null | undefined) ?? collectionParam ?? 'blog'
    const order = siblings ? (siblings.read(rows.slice(offset + categories.length), resource).posts as unknown as ListedPost[]).filter(item => (item.collection ?? 'blog') === collection).map(item => item.id) : []
    const at = one('at') === null ? null : Number(one('at'))
    const savedCount = (post?.content_document?.blocks ?? []).length
    if (at !== null && (!Number.isInteger(at) || at < -1 || at >= savedCount)) throw new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.no_block_at_place') })
    const context = rows.at(-1)!.results[0] as { authors: string; youtube: 0 | 1 }
    const authors = JSON.parse(context.authors) as Array<{ id: string; name: string }>
    const setting = one('article_field')
    if (setting) {
      if (!post || !ARTICLE_SETTINGS.includes(setting as ArticleSetting)) throw new HTTPError({ statusCode: 404, message: 'Article setting not found' })
      return articleSettingDocument(event, slug, organization, post, collectionParam, setting as ArticleSetting, trees, collection)
    }
    return articleDocument(event, slug, organization, postId, collectionParam, (one('add') ?? '').split(',').filter(type => type in NEW_BLOCKS), at, post, trees, collection, order, env, authors, context.youtube === 1)
  } }
}

/** The business's authors and whether its YouTube channel is connected, as one statement's one row. */
function articleContextQuery(): BatchQuery {
  const authors = siteAuthorsQuery(websiteEditorOrganization)
  return { query: `SELECT (SELECT json_group_array(json_object('id', id, 'name', name)) FROM (${authors.query})) AS authors,
    EXISTS (SELECT 1 FROM organization_integrations WHERE organization_id = ${websiteEditorOrganization.sql} AND provider = 'youtube') AS youtube`, params: authors.params }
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

/** One article: its title, its blocks with the ones the owner is adding, its filing, and where it is published. */
function articleDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, postId: string, collectionParam: ArticleCollection | null, added: string[], at: number | null,
  post: Post | null, trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection, order: string[], env: MemberResources['env'], authors: Array<{ id: string; name: string }>, youtube: boolean): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const platform = slug === 'platform'
  const base = `/dashboard/${encodeURIComponent(slug)}/website/blog`
  const creating = postId === 'new'
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog`
  const own = (block: EditorBlock) => requestBlock(block, slot => blockMediaSlots(locale, block.type, platform).has(slot))
  const upload = photoUpload(locale, organization.id)
  const saved_blocks = (post?.content_document?.blocks ?? [NEW_BLOCKS.markdown!]) as EditorBlock[]
  // Blocks being added go after the saved block at `at` (-1 before the first, as a cover), where a block was put at the cursor, or at the end.
  const adding = added.map(type => structuredClone(NEW_BLOCKS[type]!))
  const blocks = at === null ? [...saved_blocks, ...adding] : [...saved_blocks.slice(0, at + 1), ...adding, ...saved_blocks.slice(at + 1)]
  const registry = tenantPageBlockRegistry(locale)
  const here = `${base}/${encodeURIComponent(postId)}`
  const link = (to: string, extra: Record<string, string>) => ({ to, document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(slug, 'article', { post_id: postId, ...collectionParam ? { collection: collectionParam } : {}, ...extra }) } })
  const tail = (extra: Record<string, string>, path = here) => {
    const query = new URLSearchParams({ ...collectionParam ? { collection: collectionParam } : {}, ...extra })
    return query.size ? `${path}?${query}` : path
  }
  const createdPath = `${base}/{id}`

  const fields: CatalogField[] = [
    { key: 'title', label: t('title'), placeholder: t('title'), kind: 'text', canvas: 'heading', value: post?.title ?? '', trim: true },
    { key: 'excerpt', label: t('excerpt'), placeholder: t('excerpt'), kind: 'textarea', canvas: 'lead', value: post?.excerpt ?? '', optional: true, trim: true },
    { key: 'site_author_id', label: t('authoring_author'), kind: 'select', value: String(post?.site_author_id ?? ''), optional: true, empty_as_null: true,
      choices: [{ value: '', label: t('no_author') }, ...authors.map(person => ({ value: person.id, label: person.name }))],
      add_choice: { path: `${api}/authors`, label: t('add_author'), name_label: t('author_name'), response_key: 'author', max_length: 200 } },
    ...blocks.flatMap((block, index) => {
      const prefix = `content_blocks.${index}`
      const text = block.type === 'markdown'
      const controls = blockFields(locale, block, prefix, upload, platform, { today: localDateAt(new Date(), organization.timezone), split: { list: 'content_blocks', index,
        rest: structuredClone(NEW_BLOCKS.markdown!) as unknown as Record<string, unknown>, to: type => tail({ add: type, at: String(index) }, creating ? createdPath : here) } })
        .map((field): CatalogField => field.video_url && youtube ? { ...field, video_fill: { path: `/api/organizations/${encodeURIComponent(organization.id)}/integrations/youtube/videos/{video_id}`,
          label: t('fill_from_youtube'), failed_label: t('could_not_read_this_video_from_youtube'), missing_label: t('video_not_on_your_youtube_channel'),
          targets: { title: `${prefix}.data.title`, published_at: `${prefix}.data.upload_date`, duration: `${prefix}.data.duration` } } } : field)
      // Any block but the text is its own part of the article under its name; a screen reader also hears where it is among the blocks.
      const kind = registry[block.type as keyof typeof registry]?.label ?? block.type
      if (!text) return controls.map((field, at) => at === 0 ? { ...field, section_heading: kind, section_accessible_label: t('value_1_value_2_of_value_3', { value_1: kind, value_2: index + 1, value_3: blocks.length }) } : field)
      return controls.flatMap((field): CatalogField[] => {
        if (field.key === `${prefix}.data.title` && !field.value) return []
        return [{ ...field, ...(field.key === `${prefix}.data.markdown` ? { canvas: 'body', label: t('article_body') } : { canvas: 'heading' }) }]
      })
    }),
    // A saved article opens its settings from the header; a new one, with no screens of its own yet, is filed in its form so it can be published at once.
    ...post ? [] : ARTICLE_SETTINGS.flatMap(setting => settingFields(locale, organization, null, setting, trees, collection)),
  ]

  // A block change reloads the form from its saved article.
  const needsSaved = t('save_changes')
  const requests = (body: Record<string, unknown>) => [{ path: `${api}/${encodeURIComponent(postId)}`, method: 'PATCH' as const, body: { updated_at: post!.updated_at, ...body } }]
  // A block is named by its own words, its heading or how it opens, else by its kind.
  const named = (index: number) => {
    const block = saved_blocks[index]!
    const { heading, excerpt } = sectionText(block.data)
    const words = heading || excerpt
    return words ? words.length > 48 ? `${words.slice(0, 47).trimEnd()}…` : words : registry[block.type as keyof typeof registry]?.label ?? block.type
  }
  // A row's label with where its block is drawn among the article's blocks, those being added included, as a screen reader says it and as each
  // block's heading does: "Getting started: Move up, 2 of 4". Its requests keep the saved index.
  const drawnAt = (saved: number) => at !== null && saved > at ? saved + adding.length : saved
  const placed = (label: string, index: number) => t('value_1_value_2_of_value_3', { value_1: label, value_2: drawnAt(index) + 1, value_3: blocks.length })
  const blockRows = (index: number): CatalogRow[] => {
    if (!post) return []
    const move = (direction: -1 | 1): CatalogRow[] => {
      const target = index + direction
      if (target < 0 || target >= saved_blocks.length) return []
      const next = [...saved_blocks]
      ;[next[index], next[target]] = [next[target]!, next[index]!]
      const label = `${named(index)}: ${t(direction < 0 ? 'move_up' : 'move_down')}`
      return [{ id: `block-${index}-${direction < 0 ? 'up' : 'down'}`, group: 'blocks', label, accessible_label: placed(label, index), needs_saved: needsSaved,
        action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), requests: requests({ content_blocks: next }) } }]
    }
    const remaining = saved_blocks.filter((_, at) => at !== index)
    return [...move(-1), ...move(1), { id: `block-${index}-remove`, group: 'blocks', label: `${named(index)}: ${t('remove')}`, accessible_label: placed(`${named(index)}: ${t('remove')}`, index), needs_saved: needsSaved,
      action: { kind: 'request', label: t('remove'), requests: requests({ content_blocks: remaining }) } }]
  }
  const addRows: CatalogRow[] = Object.keys(NEW_BLOCKS).map(type => ({ id: `add-${type}`, group: 'add', label: t('add_value_1', { value_1: registry[type as keyof typeof registry].label }), needs_saved: needsSaved,
    icon: registry[type as keyof typeof registry].icon.replace(/^i-lucide-/, ''), ...link(tail({ add: [...added, type].join(','), ...at === null ? {} : { at: String(at) } }), { add: [...added, type].join(','), ...at === null ? {} : { at: String(at) } }) }))

  const origin = organization.public_url
  const absolute = (path: unknown) => typeof path === 'string' && path && origin ? new URL(path, origin).toString() : null
  const publicUrl = post ? absolute(post.public_url) : null
  const previewOrigin = organization.subdomain ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: organization.subdomain, canonicalDomain: origin,
  }) : null
  const previewPath = post?.preview_url ?? post?.public_path
  const view = previewOrigin && typeof previewPath === 'string' ? new URL(previewPath, previewOrigin).href : null
  const position = post ? order.indexOf(post.id) : -1
  const reorder = (direction: -1 | 1): CatalogRow[] => {
    const neighbor = order[position + direction]
    if (position < 0 || !neighbor) return []
    const next = [...order]
    ;[next[position], next[position + direction]] = [next[position + direction]!, next[position]!]
    return [{ id: direction < 0 ? 'earlier' : 'later', group: 'publish', label: t(direction < 0 ? 'move_up' : 'move_down'),
      action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), requests: [{ path: `${api}/order`, method: 'PUT', body: { collection, post_ids: next } }] } }]
  }
  const publishable = Boolean(post && post.status !== 'published' && post.category)
  const settingRoute = (setting: ArticleSetting) => ({ to: tail({}, `${here}/${SETTING_PATHS[setting]}`), document: { kind: 'catalog_screen' as const,
    endpoint: contentScreenEndpoint(slug, 'article', { post_id: postId, ...collectionParam ? { collection: collectionParam } : {}, article_field: setting }) } })
  const publishRows: CatalogRow[] = post ? [
    // A draft is published once it has a category; until then the place to choose one is where Publish would be.
    ...post.status !== 'published' && !post.category ? [{ id: 'choose-category', group: 'publish', label: t('choose_a_category_before_publishing'), icon: 'i-lucide-folder', ...settingRoute('category') }] : [],
    ...publicUrl ? [{ id: 'view', group: 'publish', label: t('view'), external_url: publicUrl }] : [],
    ...reorder(-1), ...reorder(1),
    { id: 'delete', group: 'publish', label: t('delete_article'), status: 'error' as const,
      action: { kind: 'request' as const, label: t('delete_article'), return_to: base, requests: [{ path: `${api}/${encodeURIComponent(postId)}`, method: 'DELETE' as const }],
        confirm: { title: t('delete_article'), detail: post.title, confirm_label: t('delete_article'), cancel_label: t('cancel') } } },
  ] : []

  return { title: post ? t('article') : t('new_article'), presentation: dashboardPresentation, fields,
    groups: [{ id: 'blocks', label: '' }, { id: 'add', label: t('add_a_block') }, { id: 'tools', label: '' }, { id: 'publish', label: '' }],
    rows: [...saved_blocks.flatMap((_, index) => blockRows(index)), ...addRows,
      { id: 'manage-categories', group: 'tools', label: t('manage_categories'), icon: 'i-lucide-folder', to: `${base}/categories?${new URLSearchParams({ collection })}`,
        document: { kind: 'catalog_screen', endpoint: contentScreenEndpoint(slug, 'categories', { collection }) } },
      ...publishRows],
    save_in_header: true, require_valid_save: true, save_label: post ? t('save') : t('save_draft'),
    unsaved_label: t('draft_not_saved'),
    // Publishing saves the article and makes it public in one press: a new one once its category is chosen, a saved draft once it is filed. A published article only saves.
    ...!post ? { publish: { label: t('publish'), path: `${api}/{id}/publish`, id_key: 'id', revision_key: 'post.updated_at', required_field: 'category_id' } }
      : publishable ? { publish: { label: t('publish'), path: `${api}/{id}/publish`, id_key: 'post.id', revision_key: 'post.updated_at' } } : {},
    // A saved article with nothing changed says Saved in the header and waits; blocks being added are a change to save.
    ...post ? added.length || at !== null ? { allow_unchanged: true } : { saved_label: t('saved') } : {},
    // The header previews the article and, while it has none, adds a cover: the image the article opens with.
    header_actions: [
      ...view ? [{ id: 'preview', label: t('preview'), icon: 'i-lucide-eye', to: tail({ editMode: 'preview', previewViewport: 'desktop' }) }] : [],
      // Where the article is filed and who can find it, each its own screen, as the Vue editor's settings menu.
      ...post ? [{ id: 'settings', label: t('settings'), icon: 'i-lucide-ellipsis', menu: ARTICLE_SETTINGS.map(setting => ({ id: `setting-${setting}`, label: t(setting), ...settingRoute(setting) })) }] : [],
      ...saved_blocks[0]?.type === 'image' || added.length ? [] : [{ id: 'cover', label: t('authoring_choose_a_cover_photo'), icon: 'i-lucide-image-plus',
        ...link(tail({ add: 'image', at: '-1' }), { add: 'image', at: '-1' }) }]],
    commit: post
      ? { kind: 'submit_request', path: `${api}/${encodeURIComponent(postId)}`, method: 'PATCH', ...added.length || at !== null ? { return_to: tail({}) } : {}, base: { updated_at: post.updated_at, collection, content_blocks: blocks.map(own) } }
      : { kind: 'submit_request', path: `${api}/posts`, method: 'POST', idempotency_key: 'idempotency_key', id_key: 'id', return_to: createdPath, base: { collection, content_blocks: blocks.map(own) } },
    ...post ? { preview: catalogPreview(locale, t('value_1_preview', { value_1: post.title || t('article') }), view, true),
      localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document' as const, resource_id: post.id, resource_label: post.title || t('article'),
        settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
        fields: [{ key: 'title', label: t('title'), source: post.title }, { key: 'summary', label: t('excerpt'), source: post.excerpt ?? null, multiline: true, rows: 4 }] } } : {} }
}

/** One of an article's settings: its collection and category, its search keywords, or who can find it and when it was published. */
function articleSettingDocument(event: H3Event, slug: string, organization: DashboardOrganizationRow, post: Post, collectionParam: ArticleCollection | null, setting: ArticleSetting,
  trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const article = `/dashboard/${encodeURIComponent(slug)}/website/blog/${encodeURIComponent(post.id)}${collectionParam ? `?${new URLSearchParams({ collection: collectionParam })}` : ''}`
  const fields = settingFields(locale, organization, post, setting, trees, collection)
  return { title: t(setting), presentation: dashboardPresentation, back_to: article, fields, rows: [],
    save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false, desktop_cancel: true, require_valid_save: true, required_label: t('this_field_is_required'),
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/blog/${encodeURIComponent(post.id)}`, method: 'PATCH',
      base: { updated_at: post.updated_at }, return_to: article } }
}

/** The fields of an article's setting, as its own screen edits them and as a new article, which has no screens of its own yet, carries them in its form. */
function settingFields(locale: string, organization: DashboardOrganizationRow, post: Post | null, setting: ArticleSetting,
  trees: Record<string, ReturnType<typeof readArticleCategories>>, collection: ArticleCollection): CatalogField[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const tree = Object.values(trees).flat()
  const byId = new Map(tree.map(category => [category.id, category]))
  const trail = (id: string | null): string[] => { const category = id ? byId.get(id) : undefined; return category ? [...trail(category.parent_id), category.name] : [] }
  if (setting === 'category') return [
    { key: 'collection', label: t('collection'), kind: 'select', value: collection, clears: ['category_id'],
      choices: Object.keys(trees).map(value => ({ value, label: t(value === 'blog' ? 'blog' : 'documentation') })) },
    // A new article may be saved unfiled. A saved article's category can be changed but not removed, and moving it to the other collection means choosing one there,
    // so on its own screen the category is required and a collection change clears it until one is chosen.
    { key: 'category_id', label: t('category'), hint: t('choose_a_category_before_publishing'), kind: 'select', value: post?.category?.id ?? '',
      ...post ? {} : { optional: true, omit_empty: true },
      choices_by_field: { field: 'collection', values: Object.fromEntries(Object.entries(trees).map(([value, categories]) => [value, categories.map(category => category.id)])) },
      choices: [...post ? [] : [{ value: '', label: t('no_category') }], ...tree.map(category => ({ value: category.id, label: trail(category.id).join(' › ') }))] },
  ]
  if (setting === 'seo_keywords') return [{ key: 'seo_keywords', label: t('seo_keywords'), kind: 'text', value: post?.seo_keywords ?? '', optional: true, trim: true, max_length: 500 }]
  return [
    ...post ? [
      { key: 'status', label: t('status'), kind: 'text' as const, value: t(post.status === 'published' ? 'published' : 'draft'), display_only: true as const, optional: true },
      { key: 'published_at', label: t('date'), kind: 'text' as const, value: typeof post.published_at === 'string' ? formatTimestamp(post.published_at, locale, organization.timezone, { dateStyle: 'medium' }) : t('not_set'), display_only: true as const, optional: true },
    ] : [],
    { key: 'visibility', label: t('visibility'), kind: 'select', value: String(post?.visibility ?? 'listed'), choices: [{ value: 'listed', label: t('listed') }, { value: 'unlisted', label: t('unlisted') }] },
  ]
}
