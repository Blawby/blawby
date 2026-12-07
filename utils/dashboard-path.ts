export function isDashboardPath(path: string): boolean {
  return path === '/dashboard' || path.startsWith('/dashboard/')
}

const UNSCOPED = new Set(['account', 'app', 'onboarding', 'select-organization'])

/** The business a dashboard path names, by its slug: none for the account's own screens and the flows outside any business. */
export function dashboardOrganizationSlug(path: string): string | null {
  const [, root, scope] = path.split('/')
  return root === 'dashboard' && scope && !UNSCOPED.has(scope) ? decodeURIComponent(scope) : null
}
