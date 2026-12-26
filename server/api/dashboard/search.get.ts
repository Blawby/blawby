import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { prepareDashboardSearch } from '~/server/utils/public-search'

export default defineHandler(async (event) => {
  const value = getQuery(event).q
  const q = typeof value === 'string' ? value.trim() : ''
  if (!q) return jsonResponse({ error: 'q is required' }, { status: 400 })

  const search = prepareDashboardSearch(q)
  const context = await readDashboardMemberResources(event, undefined, search.statements)
  await assertOrganizationWideAccess(context.db, memberAccessPrincipal(context.organization, { env: context.env, event }))
  return jsonResponse({ query: q, results: await search.read(context.rows, context.organization) })
})
import { defineHandler } from 'nitro';
import { getQuery } from 'nitro/h3';
