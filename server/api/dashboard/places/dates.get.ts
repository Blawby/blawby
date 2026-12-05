import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readPlaceDatesScreen } from '~/server/utils/place-dates-screen'

export default defineHandler(async event => jsonResponse(await readPlaceDatesScreen(event), { headers: { 'cache-control': 'private, no-store' } }))
