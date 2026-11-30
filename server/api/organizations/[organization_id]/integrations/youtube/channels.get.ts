import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { jsonResponse, rethrowHttpError } from '~/server/utils/api-response'
import { linkedAccountAccessToken, requireIntegrationAccount } from '~/server/utils/auth'
import { integrationSummary, readIntegration } from '~/server/utils/organization-integrations'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { listChannels } from '~/server/utils/youtube'

/**
 * The YouTube channels a linked Google account can choose from: the channel it
 * signed in as. Which account is the caller's to say (`account_id`); without
 * one, the account the organization already uses.
 */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })

  const { env, session, organization } = await requireOrganizationAccess(event, organizationId)
  const youtube = integrationSummary(await readIntegration(env.DB, organization.id, 'youtube'))
  const accountId = event.url.searchParams.get('account_id') || youtube?.account_id || null
  if (!accountId) return jsonResponse({ success: true, account_id: null, youtube, choices: [], error: null })

  try {
    await requireIntegrationAccount(env, accountId, {
      userId: session.user.id, currentAccountId: youtube?.account_id, providerId: 'google', scopes: INTEGRATION_SCOPES.youtube,
    })
    const channels = await listChannels((await linkedAccountAccessToken(env, accountId)).accessToken)
    const choices = channels.map(channel => ({ id: channel.channel_id, name: channel.title, handle: channel.handle, image: channel.thumbnail_url }))
    return jsonResponse({ success: true, account_id: accountId, youtube, choices, error: null })
  } catch (error) {
    rethrowHttpError(error)
    console.error('youtube_channels_failed', { organizationId: organization.id, error })
    return jsonResponse({ account_id: accountId, youtube, choices: [], error: error instanceof Error ? error.message : String(error) }, { status: 502 })
  }
})
