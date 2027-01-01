import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readTenantConditionReport } from '~/server/domain/condition-report-invitations'

export default defineHandler(async event => jsonResponse(await readTenantConditionReport(cloudflareEnv(event), getRouterParam(event, 'token', { decode: true }) ?? ''), { headers: { 'Cache-Control': 'private, no-store' } }))
