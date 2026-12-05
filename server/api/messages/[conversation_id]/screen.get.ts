import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readThreadScreen } from '~/server/utils/thread-screen'

export default defineHandler(async event => jsonResponse(await readThreadScreen(event), { headers: { 'cache-control': 'private, no-store' } }))
