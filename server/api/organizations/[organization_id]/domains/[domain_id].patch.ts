import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { executeBatch, queryFirst } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { setCanonicalDomain } from '~/server/utils/domains'
import { requireOrganizationAccess } from '~/server/utils/location-access'

interface DomainPatchBody {
  role?: 'canonical'
  status?: 'disabled'
}

interface OrganizationDomainRow {
  id: string
  organization_id: string
  domain: string
  type: 'custom' | 'subdomain'
  role: 'canonical' | 'secondary'
  status: string
  created_at: string
}

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const domainId = getRouterParam(event, 'domain_id')
  let body: DomainPatchBody
  try {
    body = await readRequiredBody<DomainPatchBody>(event)
  } catch {
    return jsonResponse({ error: 'Invalid request body' }, { status: 400 })
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'Invalid request body' }, { status: 400 })
  }

  if (!organizationId || !domainId) return jsonResponse({ error: 'Organization ID and domain ID are required' }, { status: 400 })
  if (body.role && body.status) {
    return jsonResponse({ error: 'Provide only one of role or status' }, { status: 400 })
  }
  if (body.role && body.role !== 'canonical') {
    return jsonResponse({ error: 'Unsupported role value' }, { status: 400 })
  }

  const { db, session, organization } = await requireOrganizationAccess(event, organizationId)

  try {
    if (body.role === 'canonical') {
      const actorRole = organization.member_role as 'owner' | 'admin'
      const domain = await setCanonicalDomain(db, organizationId, domainId, actorRole, session.user.id)
      return jsonResponse({ success: true, domain })
    }

    if (body.status === 'disabled') {
      const now = new Date().toISOString()

      const existing = await queryFirst<OrganizationDomainRow>(db, `
        SELECT *
        FROM organization_domains
        WHERE id = ? AND organization_id = ? AND type = 'custom'
        LIMIT 1
      `, [domainId, organizationId])
      if (!existing) {
        return jsonResponse({ error: 'Domain not found' }, { status: 404 })
      }

      // One batch, so the site is never left with no canonical domain.
      const [, promoted] = await executeBatch(db, [
        { query: `UPDATE organization_domains SET status = 'disabled', role = 'secondary', updated_at = ?
            WHERE id = ? AND organization_id = ? AND type = 'custom'`, params: [now, domainId, organizationId] },
        { query: `UPDATE organization_domains SET role = 'canonical', updated_at = ?
            WHERE id = (SELECT id FROM organization_domains WHERE organization_id = ? AND type = 'custom' AND status = 'active' ORDER BY created_at LIMIT 1)
              AND NOT EXISTS (SELECT 1 FROM organization_domains WHERE organization_id = ? AND role = 'canonical') RETURNING *`,
          params: [now, organizationId, organizationId] },
        publicResourceCacheInvalidationQuery(organizationId, 'domain'),
      ], { operation: 'Disable custom domain' })
      const promotedDomain = (promoted!.results[0] as OrganizationDomainRow | undefined) ?? null

      const domain = await queryFirst<OrganizationDomainRow>(db, `
        SELECT * FROM organization_domains
        WHERE id = ? AND organization_id = ? AND type = 'custom'
        LIMIT 1
      `, [domainId, organizationId])

      if (!domain) return jsonResponse({ error: 'Domain not found' }, { status: 404 })
      return jsonResponse({ success: true, domain, promoted_domain: promotedDomain })
    }

    return jsonResponse({ error: 'No supported update provided' }, { status: 400 })
  } catch (error) {
    const normalizedError = error instanceof Error ? error : new Error('Unknown error')
    console.error('domain_update_failed', {
      organizationId, domainId, userId: session.user.id, body, error: normalizedError.message, stack: normalizedError.stack || null
    })
    return jsonResponse({ error: 'Failed to update domain' }, { status: 500 })
  }
})
import { defineHandler } from 'nitro';
import { getRouterParam  } from 'nitro/h3';
