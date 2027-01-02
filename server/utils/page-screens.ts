import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { prepareOrganizationLocations, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { blockFields, recordFields, requestBlock, type BlockReferences, type EditorBlock } from '~/server/utils/block-fields'
import { prepareTenantPages } from '~/server/utils/content/pages'
import { pageEditorPath, pageTranslationPath } from '~/server/utils/dashboard-links'
import { translationBlockKey } from '~/server/utils/dashboard-localization'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { BATCH_VIEWER, isOrganizationWideRole } from '~/server/utils/member-access'
import { prepareEditorCatalog } from '~/server/utils/product-management'
import { prepareTenantPageEditor } from '~/server/utils/tenant-pages-api'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { isPlatformSite } from '~/utils/site-routing'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { formatTenantLocalePath } from '~/utils/tenant-locale-path'
import { blockMediaSlots, createTenantPageBlock, isTenantPageBlockAllowed, tenantPageBlockRegistry, tenantPageLocalizedTextFields, type TenantPageBlockType } from '~/utils/tenant-page-blocks'
import { reorderTenantPageRecords, tenantPageBlockLabel, tenantPageRecordNouns, tenantPageRecordTitle, type TenantPageBlockCollection } from '~/server/utils/tenant-page-block-sections'
import { createTenantPageEditorData } from '~/server/utils/tenant-page-editor'
import { markdownToPlainText } from '~/utils/markdown'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { formatTimestamp, localDateAt } from '~/utils/timezone'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { catalogPreview } from '~/server/utils/dashboard-editor-resources'

type PageBlock = EditorBlock & { id: string; position: number }

/**
 * The site's pages, one page, one of its sections, and one record of a section's list, each a pane whose statements read the page and the choices
 * its sections point at in the screen's one batch. `query` is the document's own: its page, section and record.
 */
export function pageScreenPane(event: H3Event, slug: string, leaf: 'pages' | 'page' | 'section' | 'record', query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  if (leaf === 'pages') return pagesScreenPane(event, slug, query.pages_view === 'tasks')
  const variantId = String(query.page_id ?? '')
  if (leaf === 'page') {
    if (!variantId) throw new HTTPError({ statusCode: 400, message: 'A page is required' })
    const field = query.page_field
    if (field !== undefined && field !== 'title' && field !== 'summary' && field !== 'photo') throw new HTTPError({ statusCode: 404, message: 'Page field not found' })
    return editorPane(slug, variantId, [], editor => pageDocument(event, slug, editor, field))
  }
  const blockId = String(query.block_id ?? '')
  if (leaf === 'section') {
    if (!variantId || !blockId) throw new HTTPError({ statusCode: 400, message: 'A page and a section are required' })
    // A saved section's type is stored on its block; only a new section is told its type by the link that chose it.
    const locale = applicationLocale(event)
    const registry = tenantPageBlockRegistry(locale)
    const creating = blockId === 'new'
    const requested = String(query.type ?? '')
    // A new section with no type yet is the picker of section types.
    if (creating && requested && !(requested in registry)) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
    // The page and the choices its sections point at are read in one batch, so a saved section reads every type's choices.
    return editorPane(slug, variantId, referencesOf(locale, creating ? requested ? [requested] : [] : Object.keys(registry)) as Array<keyof BlockReferences>,
      editor => creating && !requested ? sectionPickerDocument(event, slug, editor, String(query.after ?? ''), String(query.before ?? '')) : sectionDocument(event, slug, editor, blockId, requested, String(query.after ?? ''), String(query.before ?? ''), query.insert === '1'))
  }
  const collection = String(query.collection ?? '')
  const at = Number(query.record_index)
  if (!variantId || !blockId || !collection || !Number.isInteger(at) || at < 0) throw new HTTPError({ statusCode: 400, message: 'A page, a section and a record are required' })
  return editorPane(slug, variantId, [], editor => recordDocument(event, slug, editor, blockId, collection, at))
}

/** The site's pages, with the ones that need something first, as a pane: the dashboard page's batch carries its statements. */
function pagesScreenPane(event: H3Event, slug: string, tasksOnly: boolean): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const plan = prepareTenantPages({ sql: BATCH_VIEWER.organization })
  return { slug, statements: plan.queries, read: async ({ organization, rows }) => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const pages = plan.read(rows, organization.id).pages.slice().sort((left, right) => Number(right.path === '/') - Number(left.path === '/'))
    const base = `/dashboard/${encodeURIComponent(slug)}/website/pages`
    const tasks = pageTasks(pages, slug, locale, organization.vertical)
    const edited = (iso: string) => t('edited_value_1', { value_1: formatTimestamp(iso, locale, organization.timezone, { month: 'short', day: 'numeric', year: 'numeric' }) })
    // Every page is shown to visitors while the site is published, and none before.
    const live = organization.status === 'active'
    // The tasks open as their own list, each opening its page, as Airbnb's View your tasks.
    if (tasksOnly) return { title: t('page_tasks'), presentation: dashboardPresentation, fields: [], rows: tasks,
      groups: [{ id: 'tasks', label: '', empty_label: t('all_pages_ready'), empty_illustration: '/images/empty-states/pages.webp' }], back_to: base }
    // One line says what the pages still need and opens the tasks; the pages follow as Vue's portrait cards: the page's own photo, its title on up to two
    // lines, whether visitors see it, and how many sections it has and when it was last edited.
    return { title: t('pages'), presentation: dashboardPresentation, fields: [], rows: [],
      ...tasks.length ? { intro: { rows: [{ id: 'page-tasks', label: t('view_your_tasks_value_1', { value_1: tasks.length }), summary: tasks.slice(0, 2).map(task => task.label).join(' · '),
        status: 'warning' as const, to: `${base}/tasks` }] } } : {},
      empty_title: t('no_pages_yet'), empty_illustration: '/images/empty-states/pages.webp',
      empty_action: { label: t('add_a_page'), to: `${base}/new` },
      header_actions: [{ id: 'add', label: t('add_a_page'), icon: 'i-lucide-plus', to: `${base}/new` }],
      card_layout: { image_ratio: 3 / 4, missing_image_label: '' },
      cards: pages.map((page): CatalogRow => ({ id: page.id, label: page.path === '/' ? t('home') : page.title, summary: `${sectionCount(page.section_count, locale)} · ${edited(page.updated_at)}`,
          badge: live ? { label: t('live'), tone: 'success' as const } : { label: t('draft'), tone: 'neutral' as const },
          ...(page.image_url ? { image: page.image_url, image_fit: 'cover' as const } : {}), to: `${base}/${encodeURIComponent(page.id)}` })) }
  } }
}

type ListedPage = ReturnType<ReturnType<typeof prepareTenantPages>['read']>['pages'][number]

/** How many sections a page has, as its card and the website's index say it. */
export const sectionCount = (count: number, locale: string) => platformText(locale, count === 0 ? 'cms.no_sections_yet' : count === 1 ? 'cms.1_section' : 'cms.value_1_sections', { value_1: count })

/** What the site's pages still need, each opening its page: an empty page needs sections, the home page a sharing photo, and a main page whose cover the site draws a cover. */
export function pageTasks(pages: ListedPage[], slug: string, locale: string, vertical: string | null): CatalogRow[] {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const copy = getVerticalCopy(vertical, locale)
  const base = `/dashboard/${encodeURIComponent(slug)}/website/pages`
  return pages.flatMap((page): CatalogRow[] => {
    // A task names its page as the page's card does, so the home page is Home.
    const title = page.path === '/' ? t('home') : page.title
    if (page.section_count === 0) return [{ id: `task-empty-${page.id}`, group: 'tasks', label: t('add_content_value_1', { value_1: title }), summary: copy.pageEmptyReason,
      value_detail: t('add_sections'), ...(page.image_url ? { image: page.image_url } : {}), to: `${base}/${encodeURIComponent(page.id)}` }]
    if (!page.image_url && !page.product_id && (page.path === '/' || page.draws_cover && ['/about', '/services', '/contact'].includes(page.path))) return [{ id: `task-photo-${page.id}`, group: 'tasks', label: t('add_photo_value_1', { value_1: title }),
      summary: copy.pagePhotosReason, value_detail: t('add_photo'), to: page.path === '/'
        ? `/dashboard/${encodeURIComponent(slug)}/website/brand/sharing-image` : `${base}/${encodeURIComponent(page.id)}/photo` }]
    return []
  })
}

/** A page screen as a pane: its editor's statements, and the document `draw` makes from what they read. */
function editorPane(slug: string, variantId: string, references: ReadonlyArray<keyof BlockReferences>, draw: (editor: Editor) => CatalogScreenDocument): MemberPane<CatalogScreenDocument> {
  const plan = prepareEditor(variantId, references)
  return { slug, statements: plan.queries, read: async resources => draw(await plan.read(resources)) }
}

/** Everything one page screen reads: the page, and the choices its sections point at, in one batch. */
function prepareEditor(variantId: string, references: ReadonlyArray<keyof BlockReferences>) {
  const creating = variantId === 'new'
  const pages = prepareTenantPages({ sql: BATCH_VIEWER.organization })
  const editor = creating ? null : prepareTenantPageEditor(variantId)
  const locations = references.includes('location') ? prepareOrganizationLocations(BATCH_VIEWER) : null
  const catalog = references.includes('product') || references.includes('collection')
    ? prepareEditorCatalog({ organizationId: { sql: BATCH_VIEWER.organization }, assignedUserId: { user: BATCH_VIEWER.user, unrestricted: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ products: ['read'] })) } }) : null
  const plans = [pages.queries, editor?.queries ?? [], locations?.queries ?? [], catalog?.queries ?? []]
  return { queries: plans.flat(), async read({ organization, rows, env }: MemberResources) {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const slices = plans.map((plan, at) => rows.slice(plans.slice(0, at).reduce((sum, previous) => sum + previous.length, 0), plans.slice(0, at + 1).reduce((sum, previous) => sum + previous.length, 0)))
    const list = pages.read(slices[0]!, organization.id)
    const read = editor ? await editor.read(slices[1]!, organization, env) : null
    if (!creating && !read) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    const resolved: BlockReferences = {
      page: list.pages.filter(page => page.id !== variantId).map(page => ({ value: page.id, label: page.title })),
      location: locations ? locations.read(slices[2]!, organization.id).locations.map(place => ({ value: place.id, label: place.title })) : [],
      product: catalog ? catalog.read(slices[3]!).products.map(product => ({ value: product.id, label: product.name })) : [],
      collection: catalog ? catalog.read(slices[3]!).collections.map(collection => ({ value: collection.id, label: collection.name })) : [],
    }
    return { organization, env, sourceLocale: list.source_locale, page: read?.page ?? null, cover: list.media.get(variantId)?.find(item => item.slot === 'cover') ?? null, publicUrl: read?.public_url ?? null, previewToken: read?.preview_token ?? null, references: resolved }
  } }
}

type Editor = Awaited<ReturnType<ReturnType<typeof prepareEditor>['read']>>
type SavedPage = NonNullable<Editor['page']>

const upload = (organizationId: string, locale: string) => photoUpload(locale, organizationId)

/** The page as a save carries it: every field and every section, so any one screen's save leaves the rest as it was. */
function pageBody(page: SavedPage, blocks: PageBlock[]) {
  return { id: page.id, page_id: page.page_id, ...(page.id === page.page_id ? { product_id: page.product_id ?? null } : {}), locale: page.locale, path: page.path, title: page.title,
    summary: page.summary ?? '', page_type: page.page_type, recipe: page.recipe || null, sort_order: page.sort_order,
    blocks: blocks.map((block, position) => ({ ...block, position })), updated_at: page.document.updated_at }
}

function savedBlocks(page: SavedPage): PageBlock[] {
  return page.blocks.map(block => ({ ...requestBlock(block as EditorBlock), id: block.id, position: block.position }) as PageBlock)
}

function referencesOf(locale: string, types: readonly string[]) {
  const registry = tenantPageBlockRegistry(locale)
  return [...new Set(types.flatMap(type => Object.values(registry[type as TenantPageBlockType]?.fields ?? {}).flatMap(field => field.reference ? [field.reference] : [])))]
}

function previewOf(editor: Editor, page: SavedPage): string | null {
  const subdomain = editor.organization.subdomain
  if (!editor.previewToken || !subdomain) return null
  const origin = tenantOrganizationOrigin({ platformDomain: editor.env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: editor.env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '', subdomain })
  if (!origin) return null
  const url = new URL(`${origin}${formatTenantLocalePath(page.path, page.locale, editor.sourceLocale) || '/'}`)
  url.searchParams.set('preview_token', editor.previewToken)
  return url.toString()
}

/** Words typed into a page are saved or given up before the reader is taken from them, as an article's are: a preview draws only what is saved. */
function saveStatus(t: (key: string) => string, editor: Editor): NonNullable<CatalogScreenDocument['save_status']> {
  return { saving: t('saving'), failed: t('save_failed'), conflict: t('page_someone_else_changed'), unsaved: t('unsaved_changes'), saved: t('saved'),
    changed: t('save_failed'), refused: t('save_failed'), conflict_detail: t('article_keep_or_load'), keep: t('keep_my_version'), load: t('load_the_latest'),
    leave_title: t('article_save_before_leaving'), leave_detail: t('page_has_unsaved_changes'), discard: t('discard'),
    // While the site is published a saved page is what visitors see.
    ...editor.organization.status === 'active' ? { leave_save: t('save_and_publish') } : {} }
}

/** One page: its title and summary, its sections, the sections it can add, and where to preview or view it. */
function pageDocument(event: H3Event, slug: string, editor: Editor, field?: 'title' | 'summary' | 'photo'): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { page, organization } = editor
  const api = `/api/editor/organizations/${encodeURIComponent(organization.id)}/pages`
  const base = `/dashboard/${encodeURIComponent(slug)}/website/pages`
  const pathField = { key: 'path', label: t('url_path'), kind: 'text', trim: true, placeholder: '/about-us', hint: t('page_path_301_help') } as const
  if (!page) {
    if (field) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    return { title: t('add_a_page'), presentation: dashboardPresentation, back_to: base, groups: [],
      fields: [
        { key: 'title', label: t('title'), kind: 'text', value: '', trim: true, max_length: 200 },
        { ...pathField, value: '', optional: true, omit_empty: true },
      ],
      require_valid_save: true, required_label: t('this_field_is_required'),
      save_label: t('create'),
      commit: { kind: 'submit_request', path: api, method: 'POST', base: { locale: editor.sourceLocale, summary: '', page_type: 'custom', recipe: null, sort_order: 0, blocks: [] }, id_key: 'page.id', return_to: `${base}/{id}` },
      rows: [] }
  }
  const blocks = savedBlocks(page)
  const pageRoute = pageEditorPath(slug, page)
  if (field === 'photo') {
    if (page.path === '/' || page.product_id) throw new HTTPError({ statusCode: 404, message: 'Page photo not found' })
    const media = `/api/editor/organizations/${encodeURIComponent(organization.id)}/media`
    return { title: t('photo'), presentation: dashboardPresentation, back_to: pageRoute, rows: [],
      fields: [{ key: 'asset_id', label: t('photo'), kind: 'upload', value: editor.cover?.asset_id ?? '', display_url: editor.cover?.public_url ?? null,
        optional: true, empty_as_null: true, omit_empty: true, submit: { key: 'asset_ids.0', format: 'text' },
        upload: { ...upload(organization.id, locale), replace_label: t('change_photo') } }],
      save_label: t('save'), allow_unchanged: false,
      commit: { kind: 'submit_request', path: `${media}/placements`, method: 'PUT',
        base: { placement: { owner_type: 'content_document', owner_id: page.id, slot: 'cover' }, asset_ids: [] }, return_to: pageRoute } }
  }
  if (field) return {
    title: t(field), presentation: dashboardPresentation, back_to: pageRoute, rows: [],
    fields: [{ key: field, label: t(field), kind: field === 'title' ? 'text' : 'textarea', value: page[field] ?? '', trim: true, optional: field === 'summary', text_editor: {}, max_length: field === 'title' ? 200 : undefined },
      ...field === 'title' && page.id === page.page_id && page.path !== '/' && page.page_type !== 'system' ? [{ ...pathField, value: page.path }] : []],
    save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false, desktop_cancel: true, save_status: saveStatus(t, editor),
    commit: { kind: 'submit_request', path: `${api}/${encodeURIComponent(page.id)}`, method: 'PATCH', base: pageBody(page, blocks), return_to: pageRoute },
  }
  const registry = tenantPageBlockRegistry(locale)
  const sectionBase = `${pageRoute}/sections`
  const addable = Object.values(registry).filter(definition => isTenantPageBlockAllowed(definition, page.recipe, page.page_type, organization.vertical))
  const sectionRows = page.blocks.map((block): CatalogRow => {
    const picture = block.media.find(item => item.slot === 'media' || item.slot === 'gallery')
    const image = picture?.thumbnail_url ?? (picture?.kind === 'image' ? picture.public_url : null)
    const { heading, excerpt } = sectionText(block.data)
    return { id: block.id, group: 'sections', label: heading || registry[block.type].label, label_lines: 2,
      summary: heading ? excerpt || registry[block.type].label : excerpt || undefined, summary_lines: 2,
      ...(image ? { image } : { icon: registry[block.type].icon }), to: `${sectionBase}/${encodeURIComponent(block.id)}` }
  })
  const preview = previewOf(editor, page)
  const previewRoute = `${pageRoute}?editMode=preview&previewViewport=desktop`
  const source = page.id === page.page_id
  // The header previews the page and adds a section from its types; the page itself is a short index of its title, summary and sections.
  return { title: page.title || t('page'), presentation: dashboardPresentation, back_to: base, image_size: 48,
    preview: { ...catalogPreview(locale, t('value_1_preview', { value_1: page.title || t('page') }), preview, true),
      ...editor.publicUrl ? { share: { url: editor.publicUrl, label: platformText(locale, 'site.experience_detail.share'), copied: platformText(locale, 'site.experience_detail.link_copied') } } : {} },
    header_actions: [
      ...source ? [] : [{ id: 'translate', label: t('translations'), icon: 'i-lucide-languages', to: pageTranslationPath(slug, page) }],
      ...preview ? [{ id: 'preview', label: t('preview'), icon: 'i-lucide-eye', to: previewRoute }] : [],
      ...addable.length ? [{ id: 'add-section', label: t('add_a_section'), icon: 'i-lucide-plus', to: `${sectionBase}/new` }] : []],
    fields: [],
    groups: [{ id: 'offering', label: '' }, { id: 'metadata', label: '' }, { id: 'sections', label: t('sections'), empty_label: t('no_sections_yet') }, { id: 'view', label: '' }, { id: 'delete', label: '' }],
    rows: [...page.product_id ? [{ id: 'offering', group: 'offering', label: t('offering'),
      to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(page.product_id)}` }] : [],
      ...(['title', 'summary'] as const).map(id => ({ id, label: t(id), summary: page[id] || t('nothing_written_yet'), to: `${pageRoute}/${id}`,
        group: 'metadata', summary_lines: 2 })),
      ...sectionRows,
      ...editor.publicUrl ? [{ id: 'view', group: 'view', label: t('view'), external_url: editor.publicUrl }] : [],
      { id: 'delete', group: 'delete', label: t('delete_page'), status: 'error' as const,
        action: { kind: 'request' as const, label: t('delete_page'), return_to: base, requests: [{ path: `${api}/${encodeURIComponent(page.id)}`, method: 'DELETE' as const, body: { updated_at: page.document.updated_at } }],
          confirm: { title: t('delete_page'), detail: page.title || t('page'), confirm_label: t('delete_page'), cancel_label: t('cancel') } } }],
    ...source ? { localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'content_document', resource_id: page.page_id, resource_label: page.title || t('page'), page: true,
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      fields: [{ key: 'title', label: t('title'), source: page.title }, { key: 'summary', label: t('summary'), source: page.summary, multiline: true, rows: 3 },
        ...page.blocks.flatMap((block, index) => tenantPageLocalizedTextFields(block, locale).map(field => ({
          key: translationBlockKey(block.id, field.path), label: `${tenantPageBlockLabel(block.type, locale)} ${index + 1} · ${field.label}`, source: field.value, multiline: true, rows: 3 })))] } } : {} }
}

/** A section's heading as the host wrote it, and a plain line of what it says, for its row in the page's index. */
export function sectionText(data: Record<string, unknown>): { heading: string; excerpt: string } {
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  const markdown = text(data.markdown) || text(data.body)
  const opening = markdown.match(/^#{1,6}\s+(.+?)\s*#*\s*(?:\n|$)/)
  const heading = text(data.title) || (opening ? markdownToPlainText(opening[1]!) : '') || text(data.text)
  const rest = opening && !text(data.title) ? markdown.slice(opening[0].length) : markdown
  const said = [rest, text(data.subtitle), text(data.description), heading === text(data.text) ? '' : text(data.text), text(data.eyebrow)].find(Boolean) ?? ''
  return { heading, excerpt: markdownToPlainText(said).replace(/\s+/g, ' ').slice(0, 300) }
}

/** The section types this page can add, each a card with its picture, its name and what it is for, opening a new section of that type. */
function sectionPickerDocument(event: H3Event, slug: string, editor: Editor, after: string, before: string): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const page = editor.page
  if (!page) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  const base = `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(page.id)}`
  const place = { ...after ? { after } : {}, ...before ? { before } : {} }
  const addable = Object.values(tenantPageBlockRegistry(locale)).filter(definition => isTenantPageBlockAllowed(definition, page.recipe, page.page_type, editor.organization.vertical))
  return { title: t('add_a_section'), presentation: dashboardPresentation, back_to: base, fields: [], rows: [],
    intro: { rows: addable.map(definition => ({ id: `add-${definition.type}`, label: definition.label, summary: definition.description, icon: definition.icon,
      to: `${base}/sections/new?${new URLSearchParams({ type: definition.type, ...place })}` })) } }
}

/** One section of a page: its own fields, a screen for each record of each list, and where it sits among the page's sections. */
function sectionDocument(event: H3Event, slug: string, editor: Editor, blockId: string, requested: string, after: string, before: string, insert: boolean): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const registry = tenantPageBlockRegistry(locale)
  const creating = blockId === 'new'
  if (!editor.page) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
  const saved = creating ? null : editor.page.blocks.find(candidate => candidate.id === blockId)
  if (!creating && !saved) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
  const type = creating ? requested : saved!.type
  const page = editor.page!
  const blocks = savedBlocks(page)
  const fieldContext = { platform: isPlatformSite({ themeId: editor.organization.theme_id }), path: page.path, recipe: page.recipe }
  const base = `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(page.id)}`
  const api = `/api/editor/organizations/${encodeURIComponent(editor.organization.id)}/pages/${encodeURIComponent(page.id)}`
  const fresh = creating ? createTenantPageBlock(type as TenantPageBlockType, createTenantPageEditorData(type as TenantPageBlockType), blocks.length) as PageBlock : null
  const block = (fresh ?? page.blocks.find(candidate => candidate.id === blockId)!) as PageBlock & { media: NonNullable<EditorBlock['media']> }
  // A new section goes after the one it was put after, or at the end.
  const anchor = before || after
  const anchorIndex = anchor ? blocks.findIndex(candidate => candidate.id === anchor) : -1
  if (anchor && anchorIndex < 0) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
  const index = creating ? anchor ? anchorIndex + Number(!before) : blocks.length : blocks.findIndex(candidate => candidate.id === blockId)
  if (insert && (!creating || !after || before || blocks[anchorIndex]?.type !== 'markdown')) throw new HTTPError({ statusCode: 404, message: 'Text section not found' })
  const prefix = `blocks.${index}`
  const definition = registry[block.type as TenantPageBlockType]
  const { fixed } = blockMediaSlots(block.type as TenantPageBlockType, fieldContext)
  const sent = [...blocks.slice(0, index), requestBlock(block, slot => fixed.includes(slot)) as PageBlock, ...blocks.slice(creating ? index : index + 1)]
  const body = (next: PageBlock[]) => pageBody(page, next)
  const patch = (next: PageBlock[]) => ({ path: api, method: 'PATCH' as const, body: body(next) })
  const fields = blockFields(locale, block, prefix, upload(editor.organization.id, locale), fieldContext, { today: localDateAt(new Date(), editor.organization.timezone), references: editor.references, recordScreens: true, grouped: true,
    sectionChoices: creating ? undefined : type => `${base}/sections/new?${new URLSearchParams({ type, after: block.id, insert: '1' })}` })

  const lists = Object.entries(definition.fields).flatMap(([name, field]) => field.kind === 'list' && field.of
    && (!field.availableWhen || field.availableWhen.equals.includes(String(block.data[field.availableWhen.field] ?? definition.fields[field.availableWhen.field]?.default ?? ''))) ? [[name, field] as const] : [])
  const recordBase = `${base}/sections/${encodeURIComponent(block.id)}`
  const recordRows = lists.flatMap(([name, field]) => {
    const records = Array.isArray(block.data[name]) ? block.data[name] as Array<Record<string, unknown>> : []
    const nouns = tenantPageRecordNouns(locale)[name as TenantPageBlockCollection]
    return creating ? [] : [
      ...records.map((record, at): CatalogRow => ({ id: `${name}-${at}`, group: name, label: tenantPageRecordTitle(record, block.type as TenantPageBlockType, name as TenantPageBlockCollection, at, locale),
        summary: String(record.description ?? record.text ?? record.url ?? ''), to: `${recordBase}/${name}/${at}` })),
      { id: `${name}-add`, group: name, label: nouns?.add ?? field.label, icon: 'i-lucide-plus', to: `${recordBase}/${name}/${records.length}` },
    ]
  })
  const move = (direction: -1 | 1): CatalogRow[] => {
    const neighbor = blocks[index + direction]
    if (creating || !neighbor) return []
    const next = [...blocks]
    ;[next[index], next[index + direction]] = [neighbor, blocks[index]!]
    return [{ id: direction < 0 ? 'up' : 'down', group: 'order', label: t(direction < 0 ? 'move_up' : 'move_down'), action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), return_to: base, requests: [patch(next)] } }]
  }
  const preview = creating ? null : previewOf(editor, page)
  return { title: definition.label, presentation: dashboardPresentation, back_to: base, fields,
    ...creating && block.type === 'divider' ? { lead: t('this_section_draws_a_line_between_the_sections_around_it_reorder_or') } : {},
    ...creating ? {} : { preview: catalogPreview(locale, t('value_1_preview', { value_1: page.title || t('page') }), preview, true) },
    groups: [...lists.map(([name, field]) => ({ id: name, label: field.label })), { id: 'view', label: '' }, { id: 'order', label: '' }],
    rows: [...recordRows, ...move(-1), ...move(1),
      ...preview ? [{ id: 'preview', group: 'view', label: t('preview'), to: `${recordBase}?editMode=preview&previewViewport=desktop` }] : [],
      ...creating ? [] : [{ id: 'remove', group: 'order', label: t('remove'), action: { kind: 'request' as const, label: t('remove'), return_to: base,
        confirm: { title: t('remove'), detail: tenantPageBlockLabel(block.type, locale), confirm_label: t('remove'), cancel_label: t('cancel') },
        requests: [patch(blocks.filter(candidate => candidate.id !== block.id).map(candidate =>
          candidate.parent_block_id === block.id ? { ...candidate, parent_block_id: block.parent_block_id ?? null } : candidate))] } }]],
    save_label: creating ? t('add') : t('save'), creates_record: creating, allow_unchanged: creating, require_valid_save: true, save_status: saveStatus(t, editor),
    commit: { kind: 'submit_request', path: api, method: 'PATCH', base: body(sent),
      ...insert ? { section_insert: { index, revision: page.document.updated_at, rest: createTenantPageBlock('markdown', createTenantPageEditorData('markdown')) as unknown as Record<string, unknown>, failed: t('block_not_placed') } } : {}, ...creating ? { return_to: `${base}/sections/${encodeURIComponent(block.id)}` } : {} } }
}

/** One record of a section's list: its columns, its pictures, and where it sits among the others. */
function recordDocument(event: H3Event, slug: string, editor: Editor, blockId: string, collection: string, at: number): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const page = editor.page
  const saved = page?.blocks.find(candidate => candidate.id === blockId) as (PageBlock & { media: NonNullable<EditorBlock['media']> }) | undefined
  if (!page || !saved) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
  const records = Array.isArray(saved.data[collection]) ? saved.data[collection] as Array<Record<string, unknown>> : []
  if (at > records.length) throw new HTTPError({ statusCode: 404, message: 'Record not found' })
  const creating = at === records.length
  const blocks = savedBlocks(page)
  const index = blocks.findIndex(candidate => candidate.id === blockId)
  const nouns = tenantPageRecordNouns(locale)[collection as TenantPageBlockCollection]
  if (!nouns) throw new HTTPError({ statusCode: 404, message: 'Record not found' })
  const api = `/api/editor/organizations/${encodeURIComponent(editor.organization.id)}/pages/${encodeURIComponent(page.id)}`
  const section = `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(page.id)}/sections/${encodeURIComponent(blockId)}`
  const prefix = `blocks.${index}`
  // The block as this screen's save sends it: the other records' pictures stay, and this record's are the form's.
  const sent = requestBlock(saved, slot => slot.startsWith(`${collection}.${at}.`)) as PageBlock
  const next = (change: (block: PageBlock) => void) => {
    const copy = structuredClone(saved) as PageBlock
    change(copy)
    return blocks.map((block, position) => position === index ? { ...requestBlock(copy as EditorBlock), id: copy.id, position: copy.position } as PageBlock : block)
  }
  const reorder = (direction: -1 | 1): CatalogRow[] => {
    const to = at + direction
    if (creating || to < 0 || to >= records.length) return []
    const swapped = records.map((_, position) => position)
    ;[swapped[at], swapped[to]] = [swapped[to]!, swapped[at]!]
    return [{ id: direction < 0 ? 'up' : 'down', group: 'order', label: t(direction < 0 ? 'move_up' : 'move_down'), action: { kind: 'request', label: t(direction < 0 ? 'move_up' : 'move_down'), return_to: section,
      requests: [{ path: api, method: 'PATCH', body: pageBody(page, next(block => reorderTenantPageRecords(block as never, collection as TenantPageBlockCollection, swapped))) }] } }]
  }
  const remaining = records.map((_, position) => position).filter(position => position !== at)
  return { title: creating ? nouns.add : tenantPageRecordTitle(records[at]!, saved.type as TenantPageBlockType, collection as TenantPageBlockCollection, at, locale), presentation: dashboardPresentation, back_to: section,
    fields: recordFields(locale, saved, collection, at, prefix, upload(editor.organization.id, locale)),
    groups: [{ id: 'order', label: '' }],
    rows: [...reorder(-1), ...reorder(1), ...creating ? [] : [{ id: 'remove', group: 'order', label: t('remove'), action: { kind: 'request' as const, label: t('remove'), return_to: section,
      requests: [{ path: api, method: 'PATCH' as const, body: pageBody(page, next(block => reorderTenantPageRecords(block as never, collection as TenantPageBlockCollection, remaining))) }] } }]],
    save_label: creating ? t('add') : t('save'), creates_record: creating, allow_unchanged: creating, require_valid_save: true, save_status: saveStatus(t, editor),
    commit: { kind: 'submit_request', path: api, method: 'PATCH', base: pageBody(page, blocks.map((block, position) => position === index ? sent : block)), return_to: section } }
}
