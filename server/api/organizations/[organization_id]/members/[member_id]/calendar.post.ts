import { defineHandler, HTTPError } from 'nitro'
import { readBody } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { memberSchedulingContext } from '~/server/utils/member-scheduling-context'
import { connectPersonalCalendar, selectBusyCalendars } from '~/server/domain/member-scheduling'
export default defineHandler(async event => {
 const {actor,memberId}=await memberSchedulingContext(event)
 const body=await readBody<{enabled?:boolean;account_id?:string}>(event)
 if(typeof body?.enabled!=='boolean' || (body.enabled && (typeof body.account_id!=='string' || !body.account_id)))throw new HTTPError({statusCode:400,message:'Choose whether to avoid double bookings.'})
 const scheduling = body.enabled
   ? await connectPersonalCalendar(actor, memberId, body.account_id!)
   : await selectBusyCalendars(actor, memberId, { account_id: null, calendar_ids: [] })
 if (!scheduling) throw new HTTPError({ statusCode: 500, message: 'Saved member settings could not be read back' })
 return jsonResponse({ scheduling })
})
