import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { memberSchedulingContext } from '~/server/utils/member-scheduling-context'
import { readMemberScheduling, readMemberSchedulingSettings } from '~/server/domain/member-scheduling'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
// The schedule, and whether the plan lets this member sync their calendar: the one read the leaf needs.
export default defineHandler(async event=>{
 const {actor,memberId}=await memberSchedulingContext(event)
 const view=getQuery(event).view
 if(view!==undefined && view!=='settings')throw new HTTPError({statusCode:400,message:'Unknown member scheduling view'})
 const scheduling=view==='settings'
  ? await readMemberSchedulingSettings(actor.env.DB,actor.organizationId,memberId)
  : await readMemberScheduling(actor.env.DB,actor.env,actor.organizationId,memberId)
 return jsonResponse({scheduling,calendar_sync:await hasOrganizationEntitlement(actor.env,actor.organizationId,'calendar_sync')})
})
