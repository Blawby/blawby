import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readSessionScreen } from '~/server/utils/session-form-screen'

export default defineHandler(async event => jsonResponse(await readSessionScreen(event), { headers: { 'cache-control': 'private, no-store' } }))
