import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { listMessageOfferings } from '~/server/domain/guest-messaging'
import { SCHEDULE_LIMITS } from '~/server/domain/guest-message-schedule'
import { scheduleChoices } from '~/server/utils/message-schedule-presentation'
import { applicationLocale } from '~/server/utils/localization'

/** What an automatic message can name and when it can be sent, for the native apps' own editor. */
export default defineHandler(async (event) => {
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const { triggers, scope, days, hours } = scheduleChoices(organization.vertical, applicationLocale(event))
  // The editor counts a day at the booking's own time in hours, so days past the hours on offer are named as days.
  const whole = days.filter(day => Math.abs(day.value * 24) > SCHEDULE_LIMITS.hours).map(day => ({ ...day, value: day.value * 24 }))
  return jsonResponse({
    ...await listMessageOfferings(db, access),
    // The editor names each moment once; a new message follows a booking by five minutes.
    triggers: (['booking_received', 'check_in', 'check_out'] as const).map(id => ({ id, label: triggers.find(trigger => trigger.value === id)!.label })),
    scope_label: scope, can_manage: access.manage, offset_days: days, offset_hours: [...whole, ...hours].sort((a, b) => a.value - b.value), max_offerings: SCHEDULE_LIMITS.offerings,
  })
})
