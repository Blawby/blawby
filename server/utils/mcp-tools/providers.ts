import { HTTPError } from 'nitro'
import { organizationTool, type McpToolDefinition } from './shared'
import { memberSchedulingList, readMemberScheduling, readMemberSchedulingSettings, requireSchedulingAccess, writeMemberScheduling, selectBusyCalendars } from '~/server/domain/member-scheduling'
import { purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'
import { requiredString, NOT_HANDLED, type McpExecutorContext } from './execution'
const member={member_id:{type:'string',minLength:1,description:'Member ID from list_organization_members, not userId. Ordinary members: only their own.'}}
const interval={type:'object',properties:{start:{type:'string',format:'date-time'},end:{type:'string',format:'date-time'}},required:['start','end'],additionalProperties:false}
const nullableString = { type: ['string', 'null'] }
const scheduling = { type: 'object', properties: {
  member_id: { type: 'string' }, timezone: nullableString, updated_at: { type: 'string' },
  weekly: { type: ['array', 'null'], items: { type: 'object', properties: { weekday: { type: 'integer', minimum: 0, maximum: 6 }, start: { type: 'string' }, end: { type: 'string' } }, required: ['weekday', 'start', 'end'] } }, time_off: { type: ['array', 'null'], items: interval },
  calendar_account_id: nullableString, calendar_ids: { type: 'array', items: { type: 'string' } }, calendar_status: { type: 'string', enum: ['internal', 'disconnected', 'ready'] },
  calendar_conflict_count: { type: 'integer' }, calendar_conflicts: { type: 'array', items: { type: 'object', properties: { session_id: { type: 'string' }, starts_at: { type: 'string' }, ends_at: { type: 'string' }, booking_count: { type: 'integer', minimum: 1 } }, required: ['session_id', 'starts_at', 'ends_at', 'booking_count'] } },
}, required: ['member_id', 'timezone', 'updated_at', 'weekly', 'time_off', 'calendar_account_id', 'calendar_ids', 'calendar_status', 'calendar_conflict_count', 'calendar_conflicts'], additionalProperties: false }
const schedulingMutation = { type: 'object', properties: Object.fromEntries(Object.entries(scheduling.properties).filter(([key]) => ['member_id', 'updated_at', 'timezone', 'weekly', 'time_off'].includes(key))), required: ['member_id', 'updated_at', 'timezone', 'weekly', 'time_off'], additionalProperties: false }
const schedulingMutationResult = { type: 'object', properties: { scheduling: schedulingMutation }, required: ['scheduling'], additionalProperties: false }
const schedulingListResult = { type: 'object', properties: { scheduling: { ...scheduling, type: ['object', 'null'] }, members: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, image: nullableString, self: { type: 'boolean' }, scheduling: { ...scheduling, type: ['object', 'null'] } }, required: ['id', 'name', 'image', 'self', 'scheduling'] } } }, oneOf: [{ required: ['scheduling'] }, { required: ['members'] }], additionalProperties: false }
const profile = { type: 'object', properties: { member_id: { type: 'string' }, updated_at: { type: 'string' }, public_name: nullableString, public_photo_url: nullableString, public_bio: nullableString, public_approved: { type: 'integer', enum: [0, 1], description: '1 approves this authored profile for display as a host on public offerings; 0 withholds it.' } }, required: ['member_id', 'updated_at', 'public_name', 'public_photo_url', 'public_bio', 'public_approved'], additionalProperties: false }
const profileResult = { type: 'object', properties: { profile }, required: ['profile'], additionalProperties: false }
const calendarMutation = { type: 'object', properties: Object.fromEntries(Object.entries(scheduling.properties).filter(([key]) => ['member_id', 'updated_at', 'calendar_account_id', 'calendar_ids', 'calendar_status', 'calendar_conflict_count'].includes(key))), required: ['member_id', 'updated_at', 'calendar_account_id', 'calendar_ids', 'calendar_status', 'calendar_conflict_count'], additionalProperties: false }
const revision = { type: ['string', 'null'], format: 'date-time', description: 'From get_member_scheduling; the profile shares it. null only if read as null.' }
type MemberSettings = NonNullable<Awaited<ReturnType<typeof readMemberScheduling>>>
function schedulingRead(saved: MemberSettings | null) {
 return saved === null ? null : Object.fromEntries(Object.keys(scheduling.properties).map(key=>[key,saved[key as keyof MemberSettings]]))
}
function profileRead(saved: Awaited<ReturnType<typeof readMemberSchedulingSettings>>) {
 return saved === null ? null : Object.fromEntries(Object.keys(profile.properties).map(key=>[key,saved[key as keyof typeof saved]]))
}
export const PROVIDERS_TOOLS:McpToolDefinition[]=[
 organizationTool({name:'get_member_scheduling',outputSchema:schedulingListResult,domain:'providers',minimumRole:'member',description:'Read a team member’s hours, time off and calendar status, or everyone’s without member_id. Members can read only their own.',inputSchema:{...member}}),
 organizationTool({name:'set_member_scheduling',outputSchema:schedulingMutationResult,domain:'providers',minimumRole:'member',description:'Change a member’s working hours or time off, with the revision from get_member_scheduling. The first time, send timezone, weekly and time_off together. Existing bookings stay.',inputSchema:{anyOf:['timezone','weekly','time_off'].map(key=>({required:[key]})),...member,timezone:{type:'string',description:'IANA timezone for these working hours.'},weekly:{type:'array',maxItems:28,items:{type:'object',properties:{weekday:{type:'integer',minimum:0,maximum:6},start:{type:'string',pattern:'^([01][0-9]|2[0-3]):[0-5][0-9]$'},end:{type:'string',pattern:'^([01][0-9]|2[0-3]):[0-5][0-9]$'}},required:['weekday','start','end'],additionalProperties:false}},time_off:{type:'array',maxItems:100,items:interval},updated_at:revision},required:['member_id','updated_at']}),
 organizationTool({name:'get_member_public_profile',outputSchema:{...profileResult,properties:{profile:{...profile,type:['object','null']}}},domain:'providers',minimumRole:'member',description:'Read a team member’s public host profile and its approval, drafts included. Members can read only their own.',inputSchema:{...member},required:['member_id']}),
 organizationTool({name:'update_member_public_profile',outputSchema:profileResult,domain:'providers',minimumRole:'member',description:'Edit a team member’s public host profile, with the revision from get_member_public_profile. Edits withdraw approval unless an owner or admin sends public_approved true, which needs a public_name.',inputSchema:{anyOf:['public_name','public_photo_url','public_bio','public_approved'].map(key=>({required:[key]})),...member,updated_at:revision,public_name:{type:['string','null'],maxLength:100},public_photo_url:{type:['string','null'],format:'uri',maxLength:2048},public_bio:{type:['string','null'],maxLength:2000},public_approved:{type:'boolean',description:'Owners and admins: true shows the profile to guests.'}},required:['member_id','updated_at']}),
 organizationTool({name:'set_member_busy_calendars',outputSchema:{type:'object',properties:{scheduling:calendarMutation},required:['scheduling'],additionalProperties:false},domain:'providers',minimumRole:'member',description:'Choose which Google calendars block a member’s bookable time. Members choose from their own linked account; an admin can disconnect it. Needs the Business plan and saved working hours.',inputSchema:{anyOf:[{properties:{account_id:{type:'string',minLength:1}}},{properties:{account_id:{type:'null'},calendar_ids:{maxItems:0}}}],...member,account_id:{type:['string','null'],description:'The member’s linked Google account; null with no calendars disconnects.'},calendar_ids:{type:'array',maxItems:10,uniqueItems:true,items:{type:'string',minLength:1,maxLength:1024},description:'Calendars that block their time; empty pauses checking.'}},required:['member_id','account_id','calendar_ids']}),
]
export async function handleProvidersTools(ctx:McpExecutorContext):Promise<unknown> {
 const {organization,args,toolName}=ctx
 const actor={env:organization.env,organizationId:organization.organizationId,userId:organization.userId}
 if(toolName==='get_member_scheduling' && args.member_id===undefined)return {members:(await memberSchedulingList(actor)).members.map(member=>({...member,scheduling:schedulingRead(member.scheduling)}))}
 const memberId=requiredString(args,'member_id')
 await requireSchedulingAccess(actor,memberId)
 if(toolName==='get_member_scheduling')return {scheduling:schedulingRead(await readMemberScheduling(organization.db,actor.env,actor.organizationId,memberId))}
 if(toolName==='get_member_public_profile')return {profile:profileRead(await readMemberSchedulingSettings(organization.db,actor.organizationId,memberId))}
 if(toolName==='set_member_scheduling' || toolName==='update_member_public_profile') {
  const input={...args};delete input.member_id
  const saved=await writeMemberScheduling(actor,memberId,input as unknown as Parameters<typeof writeMemberScheduling>[2])
  await purgePublicResourceCacheNow(actor.env,actor.organizationId)
  return toolName==='update_member_public_profile'?{profile:profileRead(saved)}:{scheduling:{member_id:saved.member_id,updated_at:saved.updated_at,timezone:saved.timezone,weekly:saved.weekly,time_off:saved.time_off}}
 }
 if(toolName==='set_member_busy_calendars') {
  const saved=await selectBusyCalendars(actor,memberId,args as unknown as Parameters<typeof selectBusyCalendars>[2])
  if(!saved)throw new HTTPError({statusCode:404,message:'Member scheduling not found',data:{code:'MEMBER_SCHEDULING_NOT_FOUND'}})
  return {scheduling:{member_id:saved.member_id,updated_at:saved.updated_at,calendar_account_id:saved.calendar_account_id,calendar_ids:saved.calendar_ids,calendar_status:saved.calendar_status,calendar_conflict_count:saved.calendar_conflict_count}}
 }
 return NOT_HANDLED
}
