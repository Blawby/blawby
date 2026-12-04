// GET public site config: scalars every theme reads plus the universal announcement.
import { jsonResponse } from '~/server/utils/api-response'
import { getPublicConfig } from '~/server/utils/organization-config'
import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'

export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | null | undefined
  if (!organizationId) return jsonResponse({ error: 'Unknown tenant' }, { status: 404 })

  const query = getQuery(event)
  return jsonResponse(await getPublicConfig(event, organizationId, typeof query.locale === 'string' ? query.locale : undefined))
})
