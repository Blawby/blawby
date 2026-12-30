import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { conversationIdParam } from '~/server/utils/conversation-request'
import { readThreadScreen } from '~/server/utils/thread-screen'

export default defineHandler(async event => jsonResponse(await readThreadScreen(event, conversationIdParam(event), event.url.searchParams), { headers: { 'cache-control': 'private, no-store' } }))
