import { defineHandler } from 'nitro'
import { createInquiry } from '~/server/domain/inquiries'
import { cloudflareEnv, jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { getPlatformOrganization } from '~/server/utils/platform-organization'
import { HELP_FORM_SOURCE } from '~/shared/messages-contract'

/** The help page's form: a case in Blawby's own inbox, under Support. */
export default defineHandler(async (event) => {
  const { db } = cloudflareEnv(event)
  if (!db) return jsonResponse({ error: 'Database not available' }, { status: 500 })
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { id: organizationId } = await getPlatformOrganization(db)
  const outcome = await createInquiry(event, { organizationId, body, source: HELP_FORM_SOURCE })
  return jsonResponse(outcome.body, { status: outcome.status })
})
