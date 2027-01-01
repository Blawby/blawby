import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { conversationRequest } from '~/server/utils/conversation-request'
import { missingReport, readConditionReports } from '~/server/domain/condition-reports'
import { conditionReportToken } from '~/server/domain/condition-report-invitations'

/** The finalized lease's conversation gives each verified signer their own report link. */
export default defineHandler(async event => {
  const { db, env, user, conversation, role } = await conversationRequest(event)
  if (role !== 'guest' || conversation.kind !== 'booking' || !conversation.booking_id) throw missingReport()
  const read = await readConditionReports(db, conversation.organization_id, conversation.booking_id)
  const recipients = read.reports.find(report => report.kind === 'move_in')?.tenant_keys ?? read.tenants
  const tenant = recipients?.find(tenant => tenant.key === `user:${user.id}` || user.emailVerified && tenant.key === `email:${user.email.toLowerCase()}`)
  if (!tenant) throw missingReport()
  const token = await conditionReportToken(env, read, 'move_in', tenant.key)
  const url = new URL(`/condition-report/${encodeURIComponent(token)}`, platformOrigin(env)).href
  const headers = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }
  if (new URL(event.req.url).searchParams.get('open') === 'browser') return new Response(null, { status: 303, headers: { ...headers, location: url } })
  return jsonResponse({ url }, { headers })
})
