import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readStaffInviteForm } from '~/server/utils/dashboard-members'

export default defineHandler(async event => jsonResponse(await readStaffInviteForm(event), { headers: { 'cache-control': 'private, no-store' } }))
