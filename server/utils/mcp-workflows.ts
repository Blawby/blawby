import { HTTPError } from 'nitro'
import type { CloudflareEnv } from "~/server/utils/auth";
import { queryAll, queryFirst } from "~/server/db";
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { listUserOrganizations, resolveOrganizationMembership } from '~/server/utils/member-access'
import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'

export async function listOrganizationsForUser(
  db: D1Database,
  env: CloudflareEnv,
  userId: string,
) {
  const orgIds = (await listUserOrganizations(env, userId)).map(organization => organization.id)
  if (!orgIds.length) return [];

  const organizations = await queryAll<Record<string, unknown> & { id: string; subdomain: string | null; public_url: string | null }>(db, `
    SELECT s.id, s.theme_id, s.name, s.slug, s.subdomain,
           (SELECT domain FROM organization_domains WHERE organization_id = s.id AND role = 'canonical' AND status = 'active' AND type = 'custom') AS custom_domain, (SELECT 'https://' || domain FROM organization_domains WHERE organization_id = s.id AND role = 'canonical' AND status = 'active' AND ${publicTenantVisibilitySql('s', false)}) AS public_url, s.status, s."createdAt" AS created_at, s.updated_at, s.onboarding_status
    FROM organization s
    WHERE s.id IN (SELECT value FROM json_each(?))
    ORDER BY s."createdAt" DESC
  `, [d1JsonStringSet(orgIds)]);
  return organizations.map(organization => ({ ...organization, public_url: organization.public_url ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '',
    freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: organization.subdomain ?? '',
    canonicalDomain: organization.public_url,
  }) : null }))
}

export async function getOrganizationForMcp(
  db: D1Database,
  env: CloudflareEnv,
  organizationId: string,
  userId: string,
) {
  const organization = await queryFirst<Record<string, unknown> & { subdomain: string | null; public_url: string | null }>(db, `
      SELECT s.id, s.name, s.theme_id, s.slug, s.subdomain,
             (SELECT domain FROM organization_domains WHERE organization_id = s.id AND role = 'canonical' AND status = 'active' AND type = 'custom') AS custom_domain, (SELECT 'https://' || domain FROM organization_domains WHERE organization_id = s.id AND role = 'canonical' AND status = 'active' AND ${publicTenantVisibilitySql('s', false)}) AS public_url, s.status, s.updated_at, s.onboarding_status
      FROM organization s
      WHERE s.id = ?
      LIMIT 1
    `, [organizationId]);

  const membership = await resolveOrganizationMembership(env, { organizationId, userId })
  if (!organization || !membership) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found or access denied' });
  return { ...organization, public_url: organization.public_url ? tenantOrganizationOrigin({
    platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '',
    freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '',
    subdomain: organization.subdomain ?? '',
    canonicalDomain: organization.public_url,
  }) : null };
}


