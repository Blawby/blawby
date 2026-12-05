import {defineHandler} from 'nitro'
import {getQuery} from 'nitro/h3'
import {jsonResponse} from '~/server/utils/api-response'
import {readPaymentsView} from '~/server/utils/dashboard-earnings'
export default defineHandler(async event=>{
 const result=await readPaymentsView(event,getQuery(event))
 return result instanceof Response?result:jsonResponse(result,{headers:{'cache-control':'private, no-store'}})
})
