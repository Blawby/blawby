import type { DashboardDocumentLink } from './dashboard-presentation'

export const MENU_INSTALL_PROMPT = {
  label: 'Install Blawby app', detail: 'Add to home screen for full-screen access', button_label: 'Install',
  image: '/images/website/storefront.webp', image_size: 48,
} as const

export function workspaceMenuLink(slug: string): DashboardDocumentLink {
  return {
    to: `/dashboard/${encodeURIComponent(slug)}/menu`,
    document: { kind: 'catalog_screen', endpoint: '/api/dashboard/menu?' + new URLSearchParams({ org: slug, view: 'screen' }) },
  }
}
