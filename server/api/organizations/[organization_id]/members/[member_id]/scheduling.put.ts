import { defineHandler } from 'nitro'
import { readBody } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { memberSchedulingContext } from '~/server/utils/member-scheduling-context'
import { writeMemberScheduling } from '~/server/domain/member-scheduling'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
export default defineHandler(async event=>{const {actor,memberId}=await memberSchedulingContext(event);const scheduling=await writeMemberScheduling(actor,memberId,(await readBody<Parameters<typeof writeMemberScheduling>[2]>(event))!);await publishBusinessInvalidation(actor.env,actor.organizationId);return jsonResponse({scheduling})})
