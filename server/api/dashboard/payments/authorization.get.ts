import {defineHandler} from 'nitro'
import {getQuery} from 'nitro/h3'
import {jsonResponse} from '~/server/utils/api-response'
import {readRefundAuthorization} from '~/server/utils/dashboard-earnings'
export default defineHandler(async event=>jsonResponse(await readRefundAuthorization(event,getQuery(event).id)))
