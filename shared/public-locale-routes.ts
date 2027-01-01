import { splitLocalePrefix } from '../utils/tenant-locale-path'

export const MCP_TOOL_REFERENCE_PATH = '/docs/mcp-tool-reference'
export const DOCUMENT_ONLY_PUBLIC_PATHS = ['/menu', '/reviews', '/locations/:slug/menu', '/locations/:slug/reviews', MCP_TOOL_REFERENCE_PATH] as const

export function isMcpToolReferencePath(path: string): boolean {
  return splitLocalePrefix(path).sourcePath.replace(/\/$/, '') === MCP_TOOL_REFERENCE_PATH
}

export function isDocumentOnlyPublicPath(path: string): boolean {
  const source = path.replace(/\/$/, '')
  return DOCUMENT_ONLY_PUBLIC_PATHS.some(pattern => new RegExp(`^${pattern.replace(':slug', '[^/]+')}$`).test(source))
}

export const PUBLIC_SOURCE_ROUTE_ROOTS = new Set([
  'about', 'article', 'blog', 'booking-changes', 'bookings', 'contact', 'docs', 'experiences', 'gift-vouchers', 'help', 'locations',
  'donate', 'menu', 'photos', 'policies', 'posts', 'pricing', 'privacy', 'products',
  'qa', 'reservations', 'reviews', 'schedule', 'services', 'templates', 'terms', 'third-party-notices',
])

export function isPublicSourceRouteRoot(value: string): boolean {
  return PUBLIC_SOURCE_ROUTE_ROOTS.has(value)
}

export function isLocalizedPublicAliasPath(path: string): boolean {
  if (path === '/') return true
  const root = path.split('/')[1]
  return Boolean(root && isPublicSourceRouteRoot(root))
}
