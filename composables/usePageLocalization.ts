import { isTenantPageListResponse, isTenantPageResponse, type TenantPageResponse } from '~/utils/tenant-page-responses'
import {
  alignTenantPageTranslationBlocks,
  createTenantPageTranslationBlocks,
  tenantPageLocalizedTextFields,
  tenantPageTranslationSourceBlockId,
  writeTenantPageLocalizedText,
  type TenantPageBlock,
} from '~/utils/tenant-page-blocks'

/**
 * Loads and saves one page's translation. The page and its sections are one document, so a translation is another
 * variant of that document, and a save carries every section's text in that language.
 */
export function usePageLocalization(target: () => { organization_id: string; resource_id: string } | undefined) {
  const dashboardApi = useDashboardApi()
  const { locale: registryLocale } = useI18n()
  const current = () => target() ?? (() => { throw new Error('No page is being translated') })()
  const pages = (locale?: string) => `/api/editor/organizations/${encodeURIComponent(current().organization_id)}/pages${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`
  const key = (blockId: string, path: readonly (string | number)[]) => `content:${blockId}:${path.join('.')}`
  let state: { locale: string; variant: TenantPageResponse | null; blocks: TenantPageBlock[]; source: TenantPageResponse } | null = null
  let generation = 0

  async function readPage(locale?: string) {
    const list = await dashboardApi<{ pages: Array<{ id: string; page_id: string }> }>(pages(locale), { validate: isTenantPageListResponse })
    const summary = list.pages.find(page => page.page_id === current().resource_id)
    if (!summary) return null
    return (await dashboardApi<{ page: TenantPageResponse }>(`/api/editor/organizations/${encodeURIComponent(current().organization_id)}/pages/${summary.id}`, { validate: isTenantPageResponse })).page
  }

  async function load(locale: string): Promise<Record<string, unknown>> {
    const ask = ++generation
    const source = await readPage()
    if (!source) throw new Error('The source page is unavailable.')
    const variant = await readPage(locale)
    const blocks = variant ? alignTenantPageTranslationBlocks(toRaw(source.blocks), variant.blocks) : createTenantPageTranslationBlocks(toRaw(source.blocks))
    // A language switched twice resolves in whatever order the network chose; only the answer to the question still being asked lands.
    if (ask !== generation) return {}
    state = { locale, variant, blocks, source }
    const values: Record<string, unknown> = {}
    if (variant) {
      values.title = variant.title
      if (variant.summary) values.summary = variant.summary
    }
    for (const sourceBlock of source.blocks) {
      const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
      if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
      for (const field of tenantPageLocalizedTextFields(block, registryLocale.value)) values[key(sourceBlock.id, field.path)] = field.value
    }
    return values
  }

  async function save(locale: string, submitted: Record<string, unknown>): Promise<void> {
    if (!state || state.locale !== locale) throw new Error('Choose the language again before saving.')
    const { source, variant } = state
    const title = submitted.title
    if (typeof title !== 'string' || !title.trim()) throw new Error('Add the translated page title before saving.')
    const blocks = structuredClone(toRaw(state.blocks))
    for (const sourceBlock of source.blocks) {
      const block = blocks.find(candidate => tenantPageTranslationSourceBlockId(candidate) === sourceBlock.id)
      if (!block) throw new Error(`The translation for source block ${sourceBlock.id} is unavailable.`)
      for (const field of tenantPageLocalizedTextFields(block, registryLocale.value)) {
        const value = submitted[key(sourceBlock.id, field.path)]
        if (typeof value === 'string') writeTenantPageLocalizedText(block, field.path, value)
      }
    }
    const body = { id: variant?.id, page_id: source.page_id, locale, path: variant?.path ?? source.path, title: title.trim(), summary: typeof submitted.summary === 'string' ? submitted.summary : '',
      page_type: source.page_type, recipe: source.recipe || null, ...(variant ? { sort_order: source.sort_order } : {}), blocks, updated_at: variant?.document.updated_at }
    const base = `/api/editor/organizations/${encodeURIComponent(current().organization_id)}/pages`
    const response = variant
      ? await dashboardApi<{ page: TenantPageResponse }>(`${base}/${variant.id}`, { method: 'PATCH', body, validate: isTenantPageResponse })
      : await dashboardApi<{ page: TenantPageResponse }>(base, { method: 'POST', body, validate: isTenantPageResponse })
    state = { locale, variant: response.page, blocks: alignTenantPageTranslationBlocks(toRaw(source.blocks), response.page.blocks), source }
  }

  return { load, save }
}
