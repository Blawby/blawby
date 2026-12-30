import { defineHandler } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { linkedAccountAccessToken, requireIntegrationAccount } from '~/server/utils/auth'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
import { DISCORD_GRANTED_SCOPES, listConnectableGuilds, readMessageChannel } from '~/server/utils/discord-bot'
import { readIntegration, storeIntegration } from '~/server/utils/organization-integrations'
import { requireOrganizationAccess } from '~/server/utils/location-access'

/**
 * The tenant's answer to "which channel". This is the only thing that writes a
 * Discord connection, so a channel is connected because somebody chose it,
 * through the linked Discord account they named, in a server that account
 * manages and the Blawby bot is in.
 */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })

  const body = await readBody<{ account_id?: string; channel_id?: string; revision?: string }>(event)
  const accountId = body?.account_id?.trim()
  const channelId = body?.channel_id?.trim()
  if (!accountId || !channelId) return jsonResponse({ error: 'Choose a Discord account and channel.' }, { status: 400 })

  const { env, session, organization } = await requireOrganizationAccess(event, organizationId)
  if (!await hasOrganizationEntitlement(env, organization.id, 'managed_service')) {
    return jsonResponse({ error: 'Discord requires the Growth plan.' }, { status: 403 })
  }

  const current = await readIntegration(env.DB, organization.id, 'discord')
  if ((current?.revision ?? null) !== (body?.revision ?? null)) return jsonResponse({ error: 'Discord changed. Reload the connection before saving.' }, { status: 409 })
  await requireIntegrationAccount(env, accountId, {
    userId: session.user.id, currentAccountId: current?.account_id, providerId: 'discord', scopes: DISCORD_GRANTED_SCOPES,
  })

  const channel = await readMessageChannel(env, channelId)
  const guilds = await listConnectableGuilds(env, (await linkedAccountAccessToken(env, accountId)).accessToken)
  if (!guilds.some(guild => guild.id === channel.guild_id)) return jsonResponse({ error: 'That Discord account does not manage the server of that channel.' }, { status: 400 })

  await storeIntegration(env.DB, organization.id, 'discord', {
    account_id: accountId, target_id: channel.id, target_name: channel.name,
  }, { revision: current?.revision ?? null })

  return jsonResponse({ success: true, channel_id: channel.id, channel_name: channel.name })
})
