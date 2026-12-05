import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readStayNightsScreen } from '~/server/utils/stay-nights-screen'

export default defineHandler(async event => jsonResponse(await readStayNightsScreen(event), { headers: { 'cache-control': 'private, no-store' } }))
