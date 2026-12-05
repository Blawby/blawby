import type { TenantPageBlock, TenantPageType } from '~/utils/tenant-page-blocks'

export interface TenantPageResponse {
  id: string
  page_id: string
  product_id?: string | null
  organization_id: string
  locale: string
  path: string
  title: string
  summary: string | null
  page_type: TenantPageType
  recipe: string | null
  sort_order: number
  blocks: TenantPageBlock[]
  document: { updated_at: string }
  updated_at: string
}

export interface TenantPageListRow {
  id: string
  page_id: string
  locale: string
  path: string
  title: string
  page_type: TenantPageType
  recipe: string | null
  sort_order: number
  updated_at: string
  /** The product the source page belongs to, or null for an ordinary page. */
  product_id: string | null
  /** False when the site's template renders a document at this path; see deleteTenantPage. */
  removable: boolean
  section_count?: number
  image_url?: string | null
}

export const websiteSettingsKey = (slug: string) => `dashboard-website-settings:${slug}`

function isOptionalString(value: unknown): value is string | null {
  return value === null || value === undefined || typeof value === 'string'
}

export function isTenantPageResponse(value: unknown): value is { page: TenantPageResponse } {
  if (!isRecord(value) || !isRecord(value.page)) return false
  const page = value.page
  return ['id', 'page_id', 'organization_id', 'locale', 'path', 'title', 'page_type', 'updated_at']
    .every(field => typeof page[field] === 'string')
    && ['summary', 'recipe'].every(field => isOptionalString(page[field]))
    && typeof page.sort_order === 'number'
    && Array.isArray(page.blocks)
    && isRecord(page.document) && typeof page.document.updated_at === 'string'
}

export function isTenantPageListResponse(value: unknown): value is { pages: TenantPageListRow[] } {
  return isRecord(value) && Array.isArray(value.pages)
    && value.pages.every(page => isRecord(page) && typeof page.id === 'string'
      && typeof page.page_id === 'string' && typeof page.title === 'string' && typeof page.path === 'string'
      && (page.product_id === null || typeof page.product_id === 'string')
      && typeof page.removable === 'boolean')
}
