import { defineHandler } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { jsonResponse } from '~/server/utils/api-response'
import { linkedAccountAccessToken, requireIntegrationAccount } from '~/server/utils/auth'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
import { readIntegration, storeIntegration } from '~/server/utils/organization-integrations'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { listChannels } from '~/server/utils/youtube'

/** Choosing the channel, through the linked Google account that signed in as it. One channel per organization. */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })

  const body = await readBody<{ revision?: unknown; account_id?: unknown; channel_id?: unknown }>(event)
  const accountId = typeof body?.account_id === 'string' ? body.account_id.trim() : ''
  const channelId = typeof body?.channel_id === 'string' ? body.channel_id.trim() : ''
  if (body?.revision !== undefined && typeof body.revision !== 'string') return jsonResponse({ error: 'Invalid connection revision' }, { status: 400 })
  if (!accountId || !channelId) return jsonResponse({ error: 'Choose a Google account and a YouTube channel.' }, { status: 400 })

  const { env, session, organization } = await requireOrganizationAccess(event, organizationId)
  if (!await hasOrganizationEntitlement(env, organization.id, 'managed_service')) {
    return jsonResponse({ error: 'YouTube requires the Growth plan.', code: 'ENTITLEMENT_REQUIRED', entitlement: 'managed_service' }, { status: 403 })
  }
  const current = await readIntegration(env.DB, organization.id, 'youtube')
  if ((current?.revision ?? null) !== (body?.revision ?? null)) return jsonResponse({ error: 'YouTube changed. Reload the connection before saving.' }, { status: 409 })
  await requireIntegrationAccount(env, accountId, { userId: session.user.id, currentAccountId: null, providerId: 'google', scopes: INTEGRATION_SCOPES.youtube })

  const channel = (await listChannels((await linkedAccountAccessToken(env, accountId)).accessToken)).find(candidate => candidate.channel_id === channelId)
  if (!channel) return jsonResponse({ error: 'That Google account is not signed in as that YouTube channel.' }, { status: 400 })

  await storeIntegration(env.DB, organization.id, 'youtube', { account_id: accountId, target_id: channel.channel_id, target_name: channel.title }, { revision: current?.revision ?? null })
  return jsonResponse({ success: true, channel_id: channel.channel_id, title: channel.title })
})
