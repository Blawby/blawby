import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { acknowledgeConditionReport } from '~/server/domain/condition-report-invitations'

export default defineHandler(async event => {
  const body = await readStrictBody<{ acknowledge?: boolean }>(event, { acknowledge: 'boolean' })
  if (body.acknowledge !== true) return jsonResponse({ error: 'Confirm that you received the report.' }, { status: 422 })
  return jsonResponse(await acknowledgeConditionReport(cloudflareEnv(event), getRouterParam(event, 'token', { decode: true }) ?? ''), { headers: { 'Cache-Control': 'private, no-store' } })
})
