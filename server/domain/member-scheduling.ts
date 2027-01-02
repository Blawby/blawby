import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { HTTPError } from 'nitro'
import { executeBatch, queryAll, queryFirst, tableColumnsSql, type BatchQuery, type DbClient } from '~/server/db'
import * as schema from '~/server/db/schema'
import { assertRoleAllows, resolveOrganizationMembership, type ViewerTerms, BATCH_VIEWER, withViewer } from '~/server/utils/member-access'
import { linkedAccountAccessToken, requireIntegrationAccount, type CloudflareEnv } from '~/server/utils/auth'
import { addLocalDays, localDateAt, localDateTimeToInstant, isValidTimezone, isValidInstant } from '~/utils/timezone'
import { MEMBER_BUSY_SCOPES, MEMBER_NAME_SQL, type MemberSchedulingSettings, type WorkingHours, type SchedulingInterval } from '~/shared/member-scheduling'
import { hasOrganizationEntitlement } from '~/server/utils/billing'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { getR2KeyFromPublicUrl } from '~/server/utils/cloudflare-r2'
import { CalendarError, google } from '~/server/utils/google-calendar'
import { BusinessWakeFailure, scheduleBusinessWake } from '~/server/cloudflare/guest-inbox-events'
import { timingSafeEqual } from 'node:crypto'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'

export interface SchedulingActor { env: CloudflareEnv; userId: string; organizationId: string }
export interface MemberScheduling {
 member_id: string; organization_id: string; timezone: string | null; weekly_json: string | null; time_off_json: string | null
 public_name: string | null; public_photo_url: string | null; public_bio: string | null; public_approved: number
 updated_at: string; updated_by: string
}
/** A member's busy-calendar selection, as member_busy_calendars holds it. */
type BusySelection = { calendar_account_id: string | null; calendar_ids_json: string }
/** The selection's columns for the member `member` names, in the order the calendars were selected. */
function busySelectionSql(member: string) {
 return `(SELECT account_id FROM member_busy_calendars WHERE member_id=${member} LIMIT 1) AS calendar_account_id,
  (SELECT json_group_array(calendar_id) FROM (SELECT calendar_id FROM member_busy_calendars WHERE member_id=${member} ORDER BY rowid)) AS calendar_ids_json`
}
export async function requireSchedulingAccess(actor: SchedulingActor, memberId: string, admin = false) {
 const membership = await resolveOrganizationMembership(actor.env, { organizationId: actor.organizationId, userId: actor.userId })
 if (!membership) throw new HTTPError({ statusCode: 403, message: 'Organization membership required' })
 const target = await queryFirst<{ id: string; userId: string }>(actor.env.DB, 'SELECT id,userId FROM member WHERE id=? AND organizationId=?', [memberId, actor.organizationId])
 if (!target) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
 if (admin || target.userId !== actor.userId) await assertRoleAllows({ ...membership, permissions: { members: ['update'] } })
 else await assertRoleAllows({ ...membership, permissions: { scheduling: ['own'] } })
 return target
}
function weeklyHours(value: unknown): WorkingHours[] {
 if (!Array.isArray(value) || value.length > 28) throw new HTTPError({ statusCode: 400, message: 'At most 28 weekly working windows are allowed', data: { code: 'INVALID_MEMBER_HOURS' } })
 return value.map(slot => {
  if (!slot || typeof slot!=='object' || !Number.isInteger(slot.weekday) || slot.weekday < 0 || slot.weekday > 6 || typeof slot.start!=='string' || typeof slot.end!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(slot.end) || slot.end <= slot.start) throw new HTTPError({ statusCode: 400, message: 'Choose an end time after the start time on the same day.', data: { code: 'INVALID_MEMBER_HOURS' } })
  return { weekday: slot.weekday, start: slot.start, end: slot.end }
 })
}
/** Reuse local-date conversions when the openings and availability checks overlap. */
export function workingWindowReader(timezone: string, weekly: WorkingHours[]) {
 if (!isValidTimezone(timezone)) throw new HTTPError({ statusCode: 400, message: 'Choose an IANA timezone' })
 const hours = weeklyHours(weekly)
 const byDate = new Map<string, SchedulingInterval[]>()
 return ({ from, until }: { from: Date; until: Date }): SchedulingInterval[] => {
  const intervals: SchedulingInterval[] = []
  const first = addLocalDays(localDateAt(from, timezone), -1)
  const last = addLocalDays(localDateAt(until, timezone), 1)
  for (let date = first; date <= last; date = addLocalDays(date, 1)) {
   let day = byDate.get(date)
   if (!day) {
    day = []
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
    for (const slot of hours) {
     if (slot.weekday !== weekday) continue
     try {
      const start = localDateTimeToInstant(date, slot.start, timezone, 'reject').toISOString()
      const end = localDateTimeToInstant(date, slot.end, timezone, 'reject').toISOString()
      if (end > start) day.push({ start, end })
     } catch {
      throw new HTTPError({ statusCode: 400, message: `On ${date}, the clocks change during these hours. Choose a different start or end time.`, data: { code: 'INVALID_MEMBER_HOURS' } })
     }
    }
    byDate.set(date, day)
   }
   intervals.push(...day)
  }
  // Merge adjacent/overlapping hours: a Session may span both working windows.
  const merged: SchedulingInterval[] = []
  for (const interval of intervals.sort((a,b)=>a.start.localeCompare(b.start))) {
   const previous=merged.at(-1)
   if (previous && previous.end>=interval.start) previous.end=previous.end>interval.end?previous.end:interval.end
   else merged.push({...interval})
  }
  return merged
 }
}

/** The member's working hours as instants, for every local day the span touches. */
export function workingWindows(timezone: string, weekly: WorkingHours[], span: { from: Date; until: Date }): SchedulingInterval[] {
 return workingWindowReader(timezone, weekly)(span)
}
function validIntervals(value: unknown): SchedulingInterval[] {
 if (!Array.isArray(value) || value.length > 100) throw new HTTPError({ statusCode: 400, message: 'At most 100 time-off intervals are allowed' })
 return value.map(v=>{
  if (!v || typeof v.start!=='string' || typeof v.end!=='string' || !isValidInstant(v.start) || !isValidInstant(v.end) || Date.parse(v.end)<=Date.parse(v.start)) throw new HTTPError({statusCode:400,message:'Time off requires valid start and end instants'})
  return {start:new Date(v.start).toISOString(),end:new Date(v.end).toISOString()}
 })
}
function memberSchedulingSummary(row: MemberScheduling & BusySelection): MemberSchedulingSettings {
 if (row.public_approved !== 0 && row.public_approved !== 1) throw new Error('Member profile has an invalid publishing state')
 const calendarIds = JSON.parse(row.calendar_ids_json) as string[]
 return {
  member_id:row.member_id,organization_id:row.organization_id,timezone:row.timezone,
  weekly:row.weekly_json===null?null:JSON.parse(row.weekly_json) as WorkingHours[],time_off:row.time_off_json===null?null:JSON.parse(row.time_off_json) as SchedulingInterval[],
  public_name:row.public_name,public_photo_url:row.public_photo_url,public_bio:row.public_bio,public_approved:row.public_approved,
  calendar_account_id:row.calendar_account_id,calendar_ids:calendarIds,
  updated_at:row.updated_at,updated_by:row.updated_by,
  calendar_status:calendarIds.length?'ready':'internal',
 }
}

/** A member's saved settings and the calendars they selected for busy times. */
export function prepareMemberSchedulingSettings(organizationId: string | { sql: string }, memberId: string | BatchQuery) {
 const member = typeof memberId === 'string' ? { query: '?', params: [memberId] } : memberId
 const organization = typeof organizationId === 'string' ? { sql: '?', params: [organizationId] } : { sql: organizationId.sql, params: [] }
 const query={query:`SELECT s.*, ${busySelectionSql('s.member_id')}
  FROM member_scheduling s WHERE s.organization_id=${organization.sql} AND s.member_id=${member.query}`,params:[...organization.params,...member.params ?? []]}
 return {query,read(result:D1Result){
  const row=result.results[0] as (MemberScheduling & BusySelection)|undefined
  return row?memberSchedulingSummary(row):null
 }}
}
export async function readMemberSchedulingSettings(db: DbClient, organizationId: string, memberId: string) {
 const plan=prepareMemberSchedulingSettings(organizationId,memberId)
 const [result]=await executeBatch(db,[plan.query])
 return plan.read(result!)
}

type MemberCalendarConflict = { session_id: string; starts_at: string; ends_at: string; booking_count: number }

/** The member's reservations that a busy time on their selected calendars overlaps. */
export function prepareMemberCalendarConflicts(organizationId: string, memberId: string | BatchQuery) {
 const member = typeof memberId === 'string' ? { query: '?', params: [memberId] } : memberId
 const now = Date.now()
 const span = { from: new Date(now).toISOString(), until: new Date(now + BUSY_HORIZON_MS).toISOString() }
 const assigned = bookingAssignedMemberSql('b', 'c.assigned_member_id')
 const query = {query:`
  SELECT b.product_session_id AS session_id,b.starts_at,b.ends_at,count(*) AS booking_count
  FROM bookings b LEFT JOIN product_booking_configs c ON c.product_id=b.product_id AND c.organization_id=b.organization_id
  WHERE b.organization_id=? AND ${assigned}=${member.query} AND b.status IN ('pending','confirmed') AND b.product_session_id IS NOT NULL
   AND b.ends_at>? AND b.starts_at<?
   AND EXISTS (SELECT 1 FROM member_busy_times t WHERE t.member_id=${assigned} AND t.starts_at<b.ends_at AND t.ends_at>b.starts_at)
  GROUP BY b.product_session_id,b.starts_at,b.ends_at ORDER BY b.starts_at,b.product_session_id`, params: [organizationId, ...member.params ?? [], span.from, span.until]}
 return { query, read(saved: MemberSchedulingSettings, result: D1Result) {
  const conflicts = saved.calendar_status === 'ready' ? result.results as MemberCalendarConflict[] : []
  return { calendar_conflict_count: conflicts.length, calendar_conflicts: conflicts.slice(0, 25) }
 } }
}

export async function readMemberScheduling(db: DbClient, organizationId: string, memberId: string) {
 const settings = prepareMemberSchedulingSettings(organizationId, memberId)
 const conflicts = prepareMemberCalendarConflicts(organizationId, memberId)
 const [saved, candidates] = await executeBatch(db, [settings.query, conflicts.query])
 const schedule = settings.read(saved!)
 return schedule ? { ...schedule, ...conflicts.read(schedule, candidates!) } : null
}

export async function writeMemberScheduling(actor: SchedulingActor, memberId: string, input: {timezone?: string; weekly?: WorkingHours[]; time_off?: SchedulingInterval[]; updated_at: string | null; public_name?: string | null; public_photo_url?: string | null; public_bio?: string | null; public_approved?: boolean}) {
 const fields=['timezone','weekly','time_off','public_name','public_photo_url','public_bio','public_approved'] as const
 if(!input || typeof input!=='object' || Array.isArray(input) || (input.updated_at!==null && (typeof input.updated_at!=='string' || !isValidInstant(input.updated_at))) || Object.keys(input).some(key=>key!=='updated_at' && !fields.includes(key as typeof fields[number])) || !fields.some(key=>input[key]!==undefined))throw new HTTPError({statusCode:400,message:'Choose the settings to change and provide their current revision'})
 if(input.timezone!==undefined && (typeof input.timezone!=='string' || !isValidTimezone(input.timezone)))throw new HTTPError({statusCode:400,message:'Choose an IANA timezone'})
 if(input.public_approved!==undefined && typeof input.public_approved!=='boolean')throw new HTTPError({statusCode:400,message:'Approval must be boolean'})
 await requireSchedulingAccess(actor,memberId)
 const db=actor.env.DB
 const current=await queryFirst<MemberScheduling>(db,'SELECT * FROM member_scheduling WHERE organization_id=? AND member_id=?',[actor.organizationId,memberId])
 if ((current?.updated_at??null)!==input.updated_at) throw new HTTPError({statusCode:409,message:'Member settings changed; reload before saving'})
 if(input.public_approved!==undefined) await requireSchedulingAccess(actor,memberId,true)
 const suppliedHours=input.timezone!==undefined || input.weekly!==undefined || input.time_off!==undefined
 if(current?.timezone==null && suppliedHours && (input.timezone===undefined || input.weekly===undefined || input.time_off===undefined))throw new HTTPError({statusCode:400,message:'Set timezone, weekly hours and time off together the first time hours are saved'})
 const timezone=input.timezone===undefined?current?.timezone??null:input.timezone
 const currentWeekly=current?.weekly_json==null?null:weeklyHours(JSON.parse(current.weekly_json))
 const currentTimeOff=current?.time_off_json==null?null:validIntervals(JSON.parse(current.time_off_json))
 const weekly=input.weekly===undefined?currentWeekly:weeklyHours(input.weekly)
 const timeOff=input.time_off===undefined?currentTimeOff:validIntervals(input.time_off)
 const changedHours=timezone!==(current?.timezone??null) || JSON.stringify(weekly)!==JSON.stringify(currentWeekly)
 const changedTimeOff=JSON.stringify(timeOff)!==JSON.stringify(currentTimeOff)
 // Hours that cannot be placed on a real clock are refused here, where the member can fix them.
 if(changedHours) workingWindows(timezone!,weekly!,{from:new Date(),until:new Date(Date.now()+370*86400000)})
 for(const [key,max] of [['public_name',100],['public_bio',2000],['public_photo_url',2048]] as const) if(input[key]!==undefined && input[key]!==null && (typeof input[key]!=='string' || input[key]!.length>max)) throw new HTTPError({statusCode:400,message:`Invalid ${key}`})
 if(input.public_photo_url) { if(!URL.canParse(input.public_photo_url))throw new HTTPError({statusCode:400,message:'Public photo must be a valid HTTPS URL'});const url=new URL(input.public_photo_url); if((url.protocol!=='https:' && getR2KeyFromPublicUrl(actor.env,input.public_photo_url)===null) || url.username || url.password) throw new HTTPError({statusCode:400,message:'Public photo must use HTTPS'}) }
 const changedProfile=['public_name','public_photo_url','public_bio'].some(key=>input[key as keyof typeof input]!==undefined && input[key as keyof typeof input]!==current?.[key as keyof typeof current])
 const approved=input.public_approved??(changedProfile?false:Boolean(current?.public_approved))
 const publicName=input.public_name===undefined?current?.public_name??null:input.public_name
 if(approved && !publicName?.trim())throw new HTTPError({statusCode:400,message:'Set a nonblank public name before publishing the member profile'})
 const now=new Date(Math.max(Date.now(),current?Date.parse(current.updated_at)+1:0)).toISOString()
 const updates=['public_name','public_photo_url','public_bio','public_approved','updated_at','updated_by',...(changedHours?['timezone','weekly_json']:[]),...(changedTimeOff?['time_off_json']:[])]
 await executeBatch(db,[{query:`INSERT INTO member_scheduling(member_id,organization_id,timezone,weekly_json,time_off_json,public_name,public_photo_url,public_bio,public_approved,updated_at,updated_by)
 SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM member WHERE id=? AND organizationId=?)
  AND (? IS NULL OR EXISTS(SELECT 1 FROM member_scheduling WHERE member_id=? AND organization_id=? AND updated_at=?))
 ON CONFLICT(member_id) DO UPDATE SET ${updates.map(field=>`${field}=excluded.${field}`).join(',')}
 WHERE member_scheduling.organization_id=excluded.organization_id AND member_scheduling.updated_at IS ?`,params:[memberId,actor.organizationId,timezone,weekly===null?null:JSON.stringify(weekly),timeOff===null?null:JSON.stringify(timeOff),publicName,input.public_photo_url===undefined?current?.public_photo_url??null:input.public_photo_url,input.public_bio===undefined?current?.public_bio??null:input.public_bio,Number(approved),now,actor.userId,memberId,actor.organizationId,input.updated_at,memberId,actor.organizationId,input.updated_at,input.updated_at],
 ...(publicName !== (current?.public_name ?? null) ? {event:{type:'calendar.changed' as const,organization_id:actor.organizationId,booking_id:null}} : {})},
 {query:"SELECT CASE WHEN changes() = 1 THEN NULL ELSE json('Member settings changed; reload before saving') END"},
 publicResourceCacheInvalidationQuery(actor.organizationId,'member-profile')],{operation:'Save member settings'}).catch(error=>{
  if(error instanceof Error && /malformed JSON/.test(error.message))throw new HTTPError({statusCode:409,message:'Member settings changed; reload before saving',cause:error})
  throw error
 })
 const saved=await readMemberSchedulingSettings(db,actor.organizationId,memberId)
 if(!saved)throw new HTTPError({statusCode:500,message:'Saved member settings could not be read back'})
 return saved
}
export async function selectBusyCalendars(actor: SchedulingActor, memberId: string, input: {account_id: string | null; calendar_ids: string[]}) {
 if(!input || (input.account_id!==null && (typeof input.account_id!=='string' || !input.account_id)))throw new HTTPError({statusCode:400,message:'Choose a linked account or explicitly disconnect it'})
 const member=await requireSchedulingAccess(actor,memberId)
 // Turning the sync on is Business; turning it off never needs a plan.
 if(Array.isArray(input.calendar_ids)&&input.calendar_ids.length&&!await hasOrganizationEntitlement(actor.env,actor.organizationId,'calendar_sync'))throw new HTTPError({statusCode:403,message:'Google Calendar sync comes with the Business plan',data:{code:'ENTITLEMENT_REQUIRED',entitlement:'calendar_sync'}})
 if(input.account_id && member.userId!==actor.userId) throw new HTTPError({statusCode:403,message:'Only the member may select their linked Google account'})
 if(!Array.isArray(input.calendar_ids)||input.calendar_ids.length>10||input.calendar_ids.some(id=>typeof id!=='string'||!id||id.length>1024)||(!input.account_id && input.calendar_ids.length>0)) throw new HTTPError({statusCode:400,message:'Choose an account and 1–10 calendars, or disconnect both'})
 const current=await queryFirst<MemberScheduling>(actor.env.DB,'SELECT * FROM member_scheduling WHERE member_id=? AND organization_id=?',[memberId,actor.organizationId])
 if(current?.timezone==null)throw new HTTPError({statusCode:409,message:'Save member hours first before selecting busy-input calendars'})
 if(input.account_id) await requireIntegrationAccount(actor.env,input.account_id,{userId:member.userId,currentAccountId:null,providerId:'google',scopes:input.calendar_ids.length?MEMBER_BUSY_SCOPES:[]})
 const db=actor.env.DB
 const watched=await queryAll<BusyCalendar>(db,'SELECT * FROM member_busy_calendars WHERE member_id=? AND organization_id=?',[memberId,actor.organizationId])
 const kept=(row:BusyCalendar)=>row.account_id===input.account_id && input.calendar_ids.includes(row.calendar_id)
 // A newly selected calendar, or one not watched yet, is watched and read before anything is saved, so the selection and its busy times land together.
 const token=input.account_id && input.calendar_ids.length?(await linkedAccountAccessToken(actor.env,input.account_id)).accessToken:null
 const opened=token?await Promise.all(input.calendar_ids.filter(id=>!watched.some(row=>kept(row) && row.calendar_id===id && row.channel_id!==null)).map(id=>openBusyCalendar(actor.env,token,input.account_id!,id))):[]
 const now=new Date(Math.max(Date.now(),Date.parse(current.updated_at)+1)).toISOString()
 const conflict='Member settings changed or this calendar is used for booking output; reload before saving'
 try {
  await executeBatch(db,[{query:`UPDATE member_scheduling SET updated_at=?,updated_by=? WHERE member_id=? AND organization_id=? AND timezone IS NOT NULL AND updated_at=? AND NOT EXISTS(SELECT 1 FROM organization_integrations WHERE organization_id=? AND provider='google_calendar' AND status<>'disabled' AND target_id IN (SELECT value FROM json_each(?)))`,params:[now,actor.userId,memberId,actor.organizationId,current.updated_at,actor.organizationId,JSON.stringify(input.calendar_ids)]},
   {query:'SELECT CASE WHEN changes() = 1 THEN NULL ELSE json(?) END',params:[conflict]},
   {query:'DELETE FROM member_busy_calendars WHERE member_id=? AND organization_id=? AND (account_id IS NOT ? OR calendar_id NOT IN (SELECT value FROM json_each(?)))',params:[memberId,actor.organizationId,input.account_id,JSON.stringify(input.calendar_ids)]},
   ...opened.flatMap(calendar=>storeBusyCalendarQueries(actor.organizationId,memberId,calendar,now))],{operation:'Select busy calendars'})
 } catch(error) {
  for(const calendar of opened) await stopBusyWatch(token!,calendar)
  if(error instanceof Error && /malformed JSON/.test(error.message))throw new HTTPError({statusCode:409,message:conflict,cause:error})
  throw error
 }
 for(const row of watched.filter(row=>!kept(row))) await stopBusyWatch((await linkedAccountAccessToken(actor.env,row.account_id)).accessToken,row)
 const expiries=[...watched.filter(row=>kept(row) && !opened.some(calendar=>calendar.calendar_id===row.calendar_id)).map(row=>row.channel_expires_at!),...opened.map(calendar=>calendar.channel_expires_at)]
 const wake=nextBusyWake(expiries,Date.now())
 if(wake!==null) await scheduleBusinessWake(actor.env,actor.organizationId,'busy_calendars',wake)
 return readMemberScheduling(db,actor.organizationId,memberId)
}
/** Busy times are read this far ahead when the member looks at their calendar state. */
const BUSY_HORIZON_MS = 94 * 86400000
const DAY_MS = 86_400_000

type BusyCalendar = typeof schema.member_busy_calendars.$inferSelect
type BusyEvent = { id: string; status?: string; transparency?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string } }
type BusyChange = { full: boolean; changed: string[]; rows: Array<[event_id: string, starts_at: string, ends_at: string]>; sync_token: string }
type BusyChannel = { channel_id: string; channel_token: string; resource_id: string; channel_expires_at: string }
type OpenedBusyCalendar = Pick<BusyCalendar, 'calendar_id' | 'account_id'> & BusyChannel & { change: BusyChange }

// Google pushes only to HTTPS with a certificate it trusts.
function busyWatchAddress(env: CloudflareEnv): string {
 const domain = env.NUXT_PUBLIC_PLATFORM_DOMAIN
 if (!domain?.startsWith('https://')) throw new HTTPError({ statusCode: 409, message: 'Google Calendar pushes busy times only to an HTTPS address, and this deployment has none', data: { code: 'CALENDAR_PUSH_UNAVAILABLE' } })
 return `${domain.replace(/\/$/, '')}/api/integrations/google-calendar/webhook`
}

/** Google's push channel on a calendar: it says "look now" whenever an event there changes, until it expires. */
async function openBusyWatch(env: CloudflareEnv, token: string, calendarId: string): Promise<BusyChannel> {
 const channel = { channel_id: crypto.randomUUID(), channel_token: crypto.randomUUID() }
 const watch = await google<{ resourceId: string; expiration: string }>(token, `/calendars/${encodeURIComponent(calendarId)}/events/watch`,
  { method: 'POST', body: JSON.stringify({ id: channel.channel_id, type: 'web_hook', address: busyWatchAddress(env), token: channel.channel_token }) })
 return { ...channel, resource_id: watch.resourceId, channel_expires_at: new Date(Number(watch.expiration)).toISOString() }
}

/** A channel Google has already dropped stays stopped; a calendar not watched yet has none. */
async function stopBusyWatch(token: string, channel: Pick<BusyCalendar, 'channel_id' | 'resource_id'>) {
 if (channel.channel_id === null) return
 try { await google(token, '/channels/stop', { method: 'POST', body: JSON.stringify({ id: channel.channel_id, resourceId: channel.resource_id }) }) }
 catch (error) { if (!(error instanceof CalendarError) || ![404, 410].includes(error.status)) throw error }
}

/** Google's free/busy rule: a cancelled event, or one shown as free, blocks nothing. An all-day event starts at midnight where the calendar is. */
function busyRows(event: BusyEvent, timeZone: string | undefined): BusyChange['rows'] {
 if (event.status === 'cancelled' || event.transparency === 'transparent') return []
 const instant = (at: BusyEvent['start']) => {
  if (at?.dateTime) return new Date(at.dateTime).toISOString()
  if (at?.date && timeZone) return localDateTimeToInstant(at.date, '00:00', timeZone, 'compatible').toISOString()
  throw new Error(`Google returned busy event ${event.id} without a time it can be placed at`)
 }
 return [[event.id, instant(event.start), instant(event.end)]]
}

/**
 * A calendar's changes since `syncToken`; without one, or once Google has
 * forgotten it, every event from yesterday on. Each page repeats the same
 * parameters, Google's rule for the position it returns to stay valid.
 */
async function readBusyChanges(token: string, calendarId: string, syncToken: string | null): Promise<BusyChange> {
 let position = syncToken
 for (;;) {
  const events: BusyEvent[] = []
  let timeZone: string | undefined, pageToken: string | undefined, next: string | undefined
  const since = new Date(Date.now() - DAY_MS).toISOString()
  try {
   do {
    const params = new URLSearchParams({ maxResults: '2500', singleEvents: 'true' })
    if (position) params.set('syncToken', position)
    else params.set('timeMin', since)
    if (pageToken) params.set('pageToken', pageToken)
    const page = await google<{ items?: BusyEvent[]; nextPageToken?: string; nextSyncToken?: string; timeZone?: string }>(token, `/calendars/${encodeURIComponent(calendarId)}/events?${params}`)
    events.push(...page.items ?? [])
    timeZone ??= page.timeZone
    pageToken = page.nextPageToken
    next = page.nextSyncToken
   } while (pageToken)
  } catch (error) {
   if (error instanceof CalendarError && error.status === 410 && position) { position = null; continue }
   throw error
  }
  if (!next) throw new Error(`Google returned no change-list position for calendar ${calendarId}`)
  return { full: position === null, changed: events.map(event => event.id), rows: events.flatMap(event => busyRows(event, timeZone)), sync_token: next }
 }
}

/** A change's busy times, written only while the calendar holds the position it read up to. */
function busyTimesQueries(memberId: string, calendarId: string, change: BusyChange): BatchQuery[] {
 const holds = { query: 'EXISTS (SELECT 1 FROM member_busy_calendars WHERE member_id=? AND calendar_id=? AND sync_token=?)', params: [memberId, calendarId, change.sync_token] }
 return [{
  query: `DELETE FROM member_busy_times WHERE member_id=? AND calendar_id=? AND (? OR event_id IN (SELECT value FROM json_each(?))) AND ${holds.query}`,
  params: [memberId, calendarId, change.full ? 1 : 0, JSON.stringify(change.changed), ...holds.params],
 }, {
  query: `INSERT INTO member_busy_times (member_id, calendar_id, event_id, starts_at, ends_at)
   SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?) WHERE ${holds.query}
   ON CONFLICT DO UPDATE SET starts_at=excluded.starts_at, ends_at=excluded.ends_at`,
  params: [memberId, calendarId, JSON.stringify(change.rows), ...holds.params],
 }]
}

/** Open the channel, then read the calendar: a change between the two arrives as a notification. */
async function openBusyCalendar(env: CloudflareEnv, token: string, accountId: string, calendarId: string): Promise<OpenedBusyCalendar> {
 const channel = await openBusyWatch(env, token, calendarId)
 try {
  return { calendar_id: calendarId, account_id: accountId, ...channel, change: await readBusyChanges(token, calendarId, null) }
 } catch (error) {
  await stopBusyWatch(token, channel)
  throw error
 }
}

function storeBusyCalendarQueries(organizationId: string, memberId: string, opened: OpenedBusyCalendar, now: string): BatchQuery[] {
 return [{
  query: `INSERT INTO member_busy_calendars (member_id, organization_id, calendar_id, account_id, channel_id, channel_token, resource_id, channel_expires_at, sync_token, pulled_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(member_id, calendar_id) DO UPDATE SET account_id=excluded.account_id, channel_id=excluded.channel_id, channel_token=excluded.channel_token,
    resource_id=excluded.resource_id, channel_expires_at=excluded.channel_expires_at, sync_token=excluded.sync_token, pulled_at=excluded.pulled_at`,
  params: [memberId, organizationId, opened.calendar_id, opened.account_id, opened.channel_id, opened.channel_token, opened.resource_id, opened.channel_expires_at, opened.change.sync_token, now],
 }, ...busyTimesQueries(memberId, opened.calendar_id, opened.change)]
}

/** Read one busy calendar's changes and store them with its new position, in one batch; a pull that lost a race reads again from the winner's position. */
export async function pullBusyCalendar(env: CloudflareEnv, calendar: BusyCalendar): Promise<void> {
 const token = await linkedAccountAccessToken(env, calendar.account_id)
 const change = await readBusyChanges(token.accessToken, calendar.calendar_id, calendar.sync_token)
 const [moved] = await executeBatch(env.DB, [{
  query: 'UPDATE member_busy_calendars SET sync_token=?, pulled_at=? WHERE member_id=? AND calendar_id=? AND sync_token IS ?',
  params: [change.sync_token, new Date().toISOString(), calendar.member_id, calendar.calendar_id, calendar.sync_token],
 }, ...busyTimesQueries(calendar.member_id, calendar.calendar_id, change)], { operation: 'Store busy times' })
 if (moved!.meta.changes === 1) return
 const current = await queryFirst<BusyCalendar>(env.DB, 'SELECT * FROM member_busy_calendars WHERE member_id=? AND calendar_id=?', [calendar.member_id, calendar.calendar_id])
 if (current && current.sync_token !== calendar.sync_token) await pullBusyCalendar(env, current)
}

/** The busy calendar a notification is for: the channel it names, proven by the token Google echoes back. */
export async function busyCalendarForChannel(db: DbClient, channelId: string, token: string): Promise<BusyCalendar | null> {
 const calendar = await queryFirst<BusyCalendar>(db, 'SELECT * FROM member_busy_calendars WHERE channel_id=?', [channelId])
 if (!calendar?.channel_token) return null
 const expected = Buffer.from(calendar.channel_token), given = Buffer.from(token)
 return expected.length === given.length && timingSafeEqual(expected, given) ? calendar : null
}

/** When to look at a business's busy calendars next: a day before the first channel expires, and at least daily. */
function nextBusyWake(expiries: string[], now: number): number | null {
 return expiries.length ? Math.min(now + DAY_MS, ...expiries.map(at => Date.parse(at) - DAY_MS)) : null
}

/**
 * Keep a business's selected busy calendars pushing. A calendar not watched
 * yet gets its channel and first read; a channel within a day of expiry is
 * replaced, as Google does not renew one; every calendar's changes are read
 * once, for whatever a notification missed; and past the Business plan every
 * selection is stopped and deleted with its busy times.
 */
export async function syncBusyCalendars(env: CloudflareEnv, organizationId: string, now: number): Promise<number | null> {
 const db = env.DB
 const selected = await queryAll<BusyCalendar>(db, 'SELECT * FROM member_busy_calendars WHERE organization_id=?', [organizationId])
 if (!selected.length) return null
 const tokens = new Map<string, Promise<string>>()
 const tokenFor = (accountId: string) => {
  if (!tokens.has(accountId)) tokens.set(accountId, linkedAccountAccessToken(env, accountId).then(token => token.accessToken))
  return tokens.get(accountId)!
 }
 if (!await hasOrganizationEntitlement(env, organizationId, 'calendar_sync')) {
  await executeBatch(db, [{ query: 'DELETE FROM member_busy_calendars WHERE organization_id=?', params: [organizationId] }], { operation: 'Stop busy calendars' })
  for (const row of selected) await stopBusyWatch(await tokenFor(row.account_id), row)
  return null
 }
 const stamp = new Date(now).toISOString()
 const expiries: string[] = []
 const failures: unknown[] = []
 // Calendars are independent: one whose grant was revoked does not keep the others from renewing, and the wake still fails with its reason.
 for (const row of selected) {
  try {
   const token = await tokenFor(row.account_id)
   if (row.channel_id === null) {
    // Only the same unwatched selection takes the channel: a calendar deselected meanwhile is not recreated.
    const opened = await openBusyCalendar(env, token, row.account_id, row.calendar_id)
    const [taken] = await executeBatch(db, [{
     query: 'UPDATE member_busy_calendars SET channel_id=?, channel_token=?, resource_id=?, channel_expires_at=?, sync_token=?, pulled_at=? WHERE member_id=? AND calendar_id=? AND account_id=? AND channel_id IS NULL',
     params: [opened.channel_id, opened.channel_token, opened.resource_id, opened.channel_expires_at, opened.change.sync_token, stamp, row.member_id, row.calendar_id, row.account_id],
    }, ...busyTimesQueries(row.member_id, row.calendar_id, opened.change)], { operation: 'Watch busy calendar' })
    if (taken!.meta.changes === 1) expiries.push(opened.channel_expires_at)
    else await stopBusyWatch(token, opened)
    continue
   }
   if (Date.parse(row.channel_expires_at!) - now < DAY_MS) {
    const channel = await openBusyWatch(env, token, row.calendar_id)
    const [renewed] = await executeBatch(db, [{
     query: 'UPDATE member_busy_calendars SET channel_id=?, channel_token=?, resource_id=?, channel_expires_at=? WHERE member_id=? AND calendar_id=? AND channel_id=?',
     params: [channel.channel_id, channel.channel_token, channel.resource_id, channel.channel_expires_at, row.member_id, row.calendar_id, row.channel_id],
    }], { operation: 'Renew busy calendar' })
    await stopBusyWatch(token, row)
    if (renewed!.meta.changes !== 1) { await stopBusyWatch(token, channel); continue }
    expiries.push(channel.channel_expires_at)
   } else expiries.push(row.channel_expires_at!)
   await pullBusyCalendar(env, row)
  } catch (error) {
   failures.push(error)
  }
 }
 const next = nextBusyWake(expiries, now)
 // A calendar that failed is read again at the next wake, at least daily; the others keep their renewal deadline.
 if (failures.length) throw new BusinessWakeFailure(failures, `${failures.length} of ${selected.length} busy calendars failed for organization ${organizationId}`, next ?? now + DAY_MS)
 return next
}

/**
 * The working windows `providerUnavailableSql` reads for sessions inside a
 * span, keyed by member id; busy times it reads from member_busy_times in the
 * same statement. A provider with hours but no entry is treated as
 * unavailable, so a caller must cover every member its sessions may name.
 */
export async function memberAvailabilityJson(db: DbClient, organizationId: string, span: { from: string; until: string }, memberIds?: string[]): Promise<string> {
 const rows = await queryAll<MemberScheduling>(db, `SELECT * FROM member_scheduling WHERE organization_id=? AND timezone IS NOT NULL${memberIds ? ' AND member_id IN (SELECT value FROM json_each(?))' : ''}`, memberIds ? [organizationId, JSON.stringify(memberIds)] : [organizationId])
 return JSON.stringify(Object.fromEntries(rows.map(row => [row.member_id, {
  windows: workingWindows(row.timezone!, JSON.parse(row.weekly_json!) as WorkingHours[], { from: new Date(span.from), until: new Date(span.until) }),
 }])))
}
export function calendarCoverageQuery(viewer: { organization: string; user: string; admin: string }, params: unknown[] = []) {
 return { query: `
  SELECT count(*) AS members, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM member_busy_calendars busy WHERE busy.member_id = m.id)) AS checking
    FROM member m JOIN user u ON u.id = m.userId
   WHERE m.organizationId = ${viewer.organization} AND (${viewer.admin} = 1 OR m.userId = ${viewer.user})
    ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 99 END, u.name`, params }
}

/** Assignment controls read saved settings, without checking every person's live calendar. */
export function prepareMemberSchedulingList(organization: string | { sql: string }, viewer: ViewerTerms) {
 const query: BatchQuery = {
  query: `SELECT m.id, ${MEMBER_NAME_SQL} AS name, u.name AS user_name, u.email, m.role, m.userId AS user_id, u.image, m.userId = ${viewer.user} AS is_self, ${tableColumnsSql(schema.member_scheduling, 'ms')},
    ${busySelectionSql('m.id')}
    FROM member m JOIN user u ON u.id = m.userId
    LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId
    WHERE m.organizationId = ${typeof organization === 'string' ? '?' : organization.sql}
      AND (${roleMatchesSql(viewer.role!, rolesAllowing({ members: ['read'] }))} OR m.userId = ${viewer.user})
    ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 99 END, u.name`,
  params: typeof organization === 'string' ? [organization] : [],
 }
 return { queries: [query], read([result]: D1Result[]) {
  const rows = result!.results as Array<Omit<MemberScheduling, 'member_id'> & BusySelection & { member_id: string | null; id: string; name: string; user_name: string; user_id: string; email: string; role: string; image: string | null; is_self: number }>
  return { members: rows.map(row => ({ id: row.id, name: row.name, user_name: row.user_name, user_id: row.user_id, email: row.email, role: row.role, image: row.image, self: Boolean(row.is_self),
   scheduling: row.member_id === null ? null : memberSchedulingSummary({ ...row, member_id: row.member_id }) })) }
 } }
}

export async function memberSchedulingList(actor: SchedulingActor) {
 const membership=await resolveOrganizationMembership(actor.env,{organizationId:actor.organizationId,userId:actor.userId})
 if(!membership)throw new HTTPError({statusCode:403,message:'Membership required'})
 const plan=prepareMemberSchedulingList({sql:BATCH_VIEWER.organization},BATCH_VIEWER)
 const viewer={query:'SELECT ? AS organization_id, ? AS user_id, ? AS role',params:[actor.organizationId,actor.userId,membership.role]}
 // The full scheduling operation also reports live conflicts; pickers use the saved projection above.
 const {members}=plan.read(await executeBatch(actor.env.DB,plan.queries.map(query=>withViewer(viewer,query))))
 return { members: await Promise.all(members.map(async ({id,name,image,self})=>({id,name,image,self,scheduling:await readMemberScheduling(actor.env.DB,actor.organizationId,id)}))) }
}
export async function connectPersonalCalendar(actor:SchedulingActor, memberId:string, accountId:string) {
 const member=await requireSchedulingAccess(actor,memberId)
 if(member.userId!==actor.userId)throw new HTTPError({statusCode:403,message:'Connect your own Google account in My account.'})
 await requireIntegrationAccount(actor.env,accountId,{userId:actor.userId,currentAccountId:null,providerId:'google',scopes:MEMBER_BUSY_SCOPES})
 const token=await linkedAccountAccessToken(actor.env,accountId)
 let next:string|undefined
 for(let page=0;page<4;page++) {
  const response=await fetch(`https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250&fields=items(id,primary),nextPageToken${next?`&pageToken=${encodeURIComponent(next)}`:''}`,{headers:{Authorization:`Bearer ${token.accessToken}`}})
  if(!response.ok)throw new HTTPError({statusCode:502,message:'Your personal calendar could not be connected. Try again.'})
  const data=await response.json() as {items?:{id:string;primary?:boolean}[];nextPageToken?:string}
  const primary=data.items?.find(calendar=>calendar.primary)
  if(primary) {
   const current=await readMemberScheduling(actor.env.DB,actor.organizationId,memberId)
   if(current?.calendar_account_id===accountId && current.calendar_ids.length===1 && current.calendar_ids[0]===primary.id)return current
   return selectBusyCalendars(actor,memberId,{account_id:accountId,calendar_ids:[primary.id]})
  }
  next=data.nextPageToken
  if(!next)break
 }
 throw new HTTPError({statusCode:502,message:'Google did not return your primary calendar.'})
}
