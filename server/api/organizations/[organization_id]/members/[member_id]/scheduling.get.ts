import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { memberSchedulingContext } from '~/server/utils/member-scheduling-context'
import { prepareMemberSchedulingSettings, readMemberScheduling } from '~/server/domain/member-scheduling'
import { executeBatch } from '~/server/db'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
// The schedule, and whether the plan lets this member sync their calendar: the one read the leaf needs.
export default defineHandler(async event=>{
 const {actor,memberId}=await memberSchedulingContext(event)
 const view=getQuery(event).view
 if(view!==undefined && view!=='settings')throw new HTTPError({statusCode:400,message:'Unknown member scheduling view'})
 if(view==='settings'){
  const settings=prepareMemberSchedulingSettings(actor.organizationId,memberId)
  const plan=prepareOrganizationPlan(actor.organizationId)
  const [schedule,subscription]=await executeBatch(actor.env.DB,[settings.query,plan.query])
  return jsonResponse({scheduling:settings.read(schedule!),calendar_sync:getPlanEntitlements(plan.read(subscription!)).calendar_sync===true})
 }
 return jsonResponse({scheduling:await readMemberScheduling(actor.env.DB,actor.env,actor.organizationId,memberId),calendar_sync:await hasOrganizationEntitlement(actor.env,actor.organizationId,'calendar_sync')})
})
