import { defineHandler, HTTPError } from 'nitro'
import { isInternalSelfFetch } from '~/server/utils/api-response'
import { BROWSER_ERROR_PATH } from '~/shared/error-telemetry'
import { normalizedPath } from '~/server/utils/tenant-routing'

// Tenant resolution middleware: every host, Blawby's own included, resolves
// to an organization. The organization's site decides whether it renders as
// the platform (marketing, docs, blog) or as a customer site.
const SESSION_SCOPED_API_PREFIXES = ["/api/billing", "/api/account", "/api/dashboard", "/api/organizations", "/api/editor/organizations", "/api/messages", "/api/mcp", "/api/integrations/channex"] as const;

export default defineHandler(async (event) => {
  // Nested self-fetches (i18n/icon/internal API calls during SSR) never carry
  // tenant context downstream handlers rely on — the real inbound request
  // already resolved tenant type/host before triggering these. Skip the DB
  // lookup and host parsing entirely rather than redoing it per phantom request.
  // Nuxt carries the resolved public organization in its native error payload.
  // Error rendering must not repeat the operation that produced the error.
  if (isInternalSelfFetch(event)) {
    return;
  }

  const url = event.url;
  // Domain verification belongs to the request host and does not read a site.
  if (url.pathname === '/.well-known/openai-apps-challenge' || url.pathname === '/.well-known/assetlinks.json') return;
  const tenantPath = normalizedPath(url.pathname);
  // Diagnostics must still reach operational logs when tenant/D1 resolution fails.
  if (tenantPath === BROWSER_ERROR_PATH) return;
  if (tenantPath === "/api/auth" || tenantPath.startsWith("/api/auth/")) return;
  // The health check pings D1 and reads no tenant; local E2E routes assert their
  // own access and never read one either. A fresh database has no platform
  // organization until the E2E seed's bootstrap creates it.
  if (tenantPath === "/api/health" || tenantPath.startsWith("/api/dev/")) return;
  // The dashboard, organization, Messages and MCP APIs are scoped by the session and the
  // organization the request names, never by the host. Resolving the platform
  // site for them cost every call its tenant row, its redirect lookups and the
  // preview check before authentication ran: six D1 statements and 100-190 ms
  // on a 401. Nothing on these paths reads the resolved tenant; the one shared
  // helper, resolvePublicOrigin, answers the platform origin without it.
  if (tenantPath === '/api/integrations/social-connections' || SESSION_SCOPED_API_PREFIXES.some(prefix => tenantPath === prefix || tenantPath.startsWith(`${prefix}/`))) return;
  // The export token identifies the home without a tenant lookup.
  if (tenantPath.startsWith('/api/calendar/export/')) return;
  // `/api/public/**` used to be skipped here because each of those routes
  // carried its own site id in the path. That id was a second answer to "which
  // tenant", arriving beside the host that already knew — and a route reachable
  // with one tenant's id on another tenant's domain. The id is gone and the
  // host is the only answer, so the public API resolves here like everything
  // else and reads `event.context.organizationId`.
  const { resolveRequestTenant } = await import('~/server/utils/tenant-resolution')
  const response = await resolveRequestTenant(event, tenantPath)
  if (response) return response
  const bindings = event.req.runtime?.cloudflare?.env as Record<string, unknown> | undefined
  const refused = event.req.headers.get('x-e2e-document-read-failure')
  if (bindings?.E2E_ALLOW_DEV_ROUTES === 'true' && (refused === '500' || refused === '503')) {
    const { assertDevRouteAllowed } = await import('~/server/utils/dev-route-auth')
    assertDevRouteAllowed(event)
    const error = new HTTPError({ status: Number(refused), message: 'E2E document read refused', data: { reason: 'E2E private failure reason' },
      ...(refused === '500' && { statusText: 'E2E private failure status' }) })
    if (refused === '500') error.stack = 'E2E private failure stack'
    throw error
  }
});
