import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { messageOfferingsQuery, readMessageOfferings, storedMessageDaysQuery, type MessageOfferingRow } from '~/server/domain/guest-messaging'
import { SCHEDULE_LIMITS } from '~/server/domain/guest-message-schedule'
import { scheduleChoices } from '~/server/utils/message-schedule-presentation'
import { applicationLocale } from '~/server/utils/localization'

type Offset = { value: number; label: string }

/** What an automatic message can name and when it can be sent, for the native apps' own editor. */
export default defineHandler(async (event) => {
  const { env, organization, rows: [offered, held] } = await readDashboardMemberResources(event, undefined, [messageOfferingsQuery({ sql: BATCH_VIEWER.organization }), storedMessageDaysQuery(BATCH_VIEWER.organization)])
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const choices = scheduleChoices(organization.vertical, applicationLocale(event))
  const [days, hours] = [choices.days, choices.hours].map(offsets => offsets.map(({ value, label }) => ({ value, label }))) as [Offset[], Offset[]]
  // The editor counts a day at the booking's own time in hours, so a stored one past the hours on offer is named as days.
  const stored = (held!.results as Array<{ days: number }>).map(row => row.days)
  const whole = days.filter(day => stored.includes(day.value)).map(day => ({ ...day, value: day.value * 24 }))
  return jsonResponse({
    ...readMessageOfferings(offered!.results as MessageOfferingRow[]),
    // The editor names each moment once; a new message follows a booking by five minutes.
    triggers: (['booking_received', 'check_in', 'check_out'] as const).map(id => ({ id, label: choices.triggers.find(trigger => trigger.value === id)!.label })),
    scope_label: choices.scope, can_manage: access.manage, offset_days: days, offset_hours: [...whole, ...hours].sort((a, b) => a.value - b.value), max_offerings: SCHEDULE_LIMITS.offerings,
  })
})
