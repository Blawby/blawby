import type { H3Event } from 'nitro'
import { HTTPError } from 'nitro'
import { leaseTermFrom, leaseTermQuery } from '~/server/domain/lease-terms'
import { bookingPane, bookingScreenBase, bookingScreenChild } from '~/server/utils/booking-detail-screen'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { childAddress } from '~/shared/dashboard-route'
import { bookingEditorPath } from '~/shared/messages-contract'
import { isValidCalendarDate } from '~/shared/calendar-date'
import { STAY_CALENDAR_DAYS } from '~/shared/bookings'
import { LONG_TERM_STAY_NIGHTS } from '~/shared/stay-cancellation'
import { formatCalendarDate, localDateAt, addLocalDays } from '~/utils/timezone'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'

export function leaseEndPane(event: H3Event, slug: string, bookingId: string, leaf: string) {
  const statement = leaseTermQuery({ organization: { sql: BATCH_VIEWER.organization, params: [] }, booking: { sql: '?', params: [bookingId] } })
  return bookingPane(event, slug, bookingId, ({ read, query, rows }): CatalogScreenDocument => {
    const booking = read.booking
    if (!read.manage || booking.unit !== 'nights' || !('agreement' in booking) || !booking.agreement?.signed_url) throw new HTTPError({ statusCode: 404, message: 'Lease not found' })
    const term = leaseTermFrom(rows[0]?.results[0])
    const locale = applicationLocale(event)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const back = bookingScreenBase(event, slug, bookingId, query.get('back'))
    const root = bookingScreenChild(slug, bookingId, back, 'lease-end')
    const renew = childAddress(root, 'renew')
    const today = localDateAt(new Date(), term.timezone)
    const day = (value: string) => formatCalendarDate(value, locale, { dateStyle: 'long' })
    const priorEnd = query.get('lease_end_date')
    const date = (key: string, label: string, value: string): CatalogField => ({ key, label, kind: 'date', value, today })
    const endpoint = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}/lease-term?org=${encodeURIComponent(slug)}`
    const page = { title: t('lease_end'), presentation: dashboardPresentation, rows: [], fields: [], back_to: back }
    const form = (title: string, fields: CatalogField[], parent: string, operation: string, extras: Record<string, unknown> = {}, save = t('continue')): CatalogScreenDocument => ({
      ...page, title, fields, back_to: parent, save_label: save, cancel_label: t('cancel'), allow_unchanged: true,
      commit: { kind: 'submit_request', path: endpoint, method: 'POST', base: { operation, version: term.version, back, ...extras }, return_key: 'to' },
    })
    const expired = term.ends <= today && !term.ongoing
    const automaticRent: CatalogRow[] = term.automaticRent ? [{ id: 'automatic-rent', label: t('payments'), to: bookingScreenChild(slug, bookingId, back, 'payment'),
      summary: t('lease_stop_autopay_to_change_dates') }] : []
    if (leaf === 'lease-end') {
      const rows: CatalogRow[] = [{ id: 'pdf', label: t('lease_signed_copy'), external_url: booking.agreement.signed_url, icon: 'i-lucide-file-text' }]
      if (term.renewal_id) rows.push({ id: 'renewal', label: t('lease_view_renewal'), to: bookingEditorPath(slug, term.renewal_id), icon: 'i-lucide-repeat' },
        { id: 'deposit', label: t('security_deposit'), summary: t('lease_deposit_on_renewal'), to: `${bookingEditorPath(slug, term.renewal_id)}/deposit`, icon: 'i-lucide-shield' })
      else rows.push({ id: 'renew', label: t('lease_renew'), to: childAddress(root, 'renew'), icon: 'i-lucide-repeat' })
      if (!term.lease_end_confirmed_at && !term.renewal_id) rows.push({ id: 'end', label: t('lease_confirm_end'), to: childAddress(root, 'end'), icon: 'i-lucide-calendar-check' })
      if (term.lease_end_confirmed_at && !term.renewal_id || expired) rows.push({ id: 'move-out', label: t('condition_move_out'), to: bookingScreenChild(slug, bookingId, back, 'condition-reports/move_out'), icon: 'i-lucide-clipboard-list' })
      return { ...page, rows, lead: t(expired ? 'lease_expired_on' : term.ongoing ? 'lease_month_to_month' : 'lease_ends_on', { value_1: day(term.ends) }) }
    }
    if (leaf === 'lease-end-end' && !term.renewal_id) return { ...form(t('lease_confirm_end'), [date('check_out_date', t('lease_current_end_date'), term.ongoing ? today : term.ends)], root, 'end', {}, t('lease_confirm_end')), lead: t('lease_end_opens_report'), rows: automaticRent }
    if (term.renewal_id) throw new HTTPError({ statusCode: 409, message: 'A renewal already exists. Open it from the current lease.' })
    if (leaf === 'lease-end-renew') return { ...page, title: t('lease_new_term'), back_to: root, lead: t('lease_renew_intro'),
      pinned_action: { id: 'continue', label: t('continue'), button: 'primary', to: childAddress(renew, 'current') } }
    if (leaf === 'lease-end-current') return { ...form(t('lease_current_term'), [date('check_out_date', t('lease_current_end_date'), term.ongoing ? today : term.ends)], renew, 'review_end'), lead: t('lease_start_after_current_term'), rows: automaticRent }
    if (!isValidCalendarDate(priorEnd)) throw new HTTPError({ statusCode: 422, message: 'Choose when the current lease will end.' })
    const dates = { lease_end_date: priorEnd }
    if (leaf === 'lease-end-term') return form(t('lease_new_dates'), [
      { key: 'start_later', label: t('lease_start_later'), kind: 'toggle', value: 'false', clears: ['next_check_in_date'] },
      { ...date('next_check_in_date', t('lease_start_date'), priorEnd), visible_when: [{ field: 'start_later', values: ['true'] }] },
      { ...date('next_check_out_date', t('lease_end_date'), [addLocalDays(priorEnd, 365), addLocalDays(today, STAY_CALENDAR_DAYS)].sort()[0]!), not_before: { field: 'next_check_in_date', days: LONG_TERM_STAY_NIGHTS } },
    ], childAddress(renew, 'current'), 'review_dates', { check_out_date: priorEnd })
    const next_check_in_date = query.get('next_check_in_date')
    const next_check_out_date = query.get('next_check_out_date')
    if (!isValidCalendarDate(next_check_in_date) || !isValidCalendarDate(next_check_out_date)) throw new HTTPError({ statusCode: 422, message: 'Choose the start and end dates for the next term.' })
    const scope = { ...dates, next_check_in_date, next_check_out_date }
    const rentPage = childAddress(renew, 'rent', scope)
    const notice = childAddress(renew, 'rent/notice', scope)
    if (leaf === 'lease-end-notice') return { ...page, title: t('monthly_rent'), back_to: rentPage, lead: t('lease_rent_notice'), rows: [
      { id: 'notified', label: t('lease_tenant_notified'), button: 'primary', to: childAddress(renew, 'rent/notice/edit', scope) },
      { id: 'later', label: t('lease_come_back'), button: 'quiet', to: rentPage },
    ] }
    if (!['lease-end-rent', 'lease-end-rent-edit'].includes(leaf) || !('currency' in booking) || !isCurrencyCode(booking.currency)) throw new HTTPError({ statusCode: 404, message: 'Lease not found' })
    const currency = booking.currency
    const rate = term.monthly_rate_minor
    const { rent_due_day: dueDay, rent_schedule: schedule } = term.settings
    const editing = leaf === 'lease-end-rent-edit' || rate === null
    const fields: CatalogField[] = editing ? [{ key: 'monthly_rate_minor', label: t('monthly_rent'), kind: 'money', suffix: currency,
      value: rate === null ? '' : minorAmountToMajor(rate, currency), minor_digits: currencyFractionDigits(currency), min: 1 }] : []
    return { ...form(t('lease_new_rent'), fields, leaf === 'lease-end-rent-edit' ? notice : childAddress(renew, 'term', dates), 'renew', {
      check_out_date: priorEnd, next_check_in_date, next_check_out_date, start_later: next_check_in_date > priorEnd, ...(editing ? { tenant_notified: leaf === 'lease-end-rent-edit' } : { monthly_rate_minor: rate }),
    }, t('lease_continue_to_agreement')), rows: [
      ...!editing && rate !== null ? [{ id: 'rent', label: t('monthly_rent'), value: formatMinorAmount(rate, currency, locale), to: notice }] : [],
      { id: 'dates', label: t('lease_new_dates'), value: `${day(next_check_in_date)} – ${day(next_check_out_date)}` },
      { id: 'deposit', label: t('security_deposit'), value: term.deposit_minor === null ? t('not_set') : formatMinorAmount(term.deposit_minor, currency, locale),
        ...(term.deposit_held_minor > 0 ? { lines: [t('lease_deposit_carries', { value_1: formatMinorAmount(term.deposit_held_minor, currency, locale) })] } : {}) },
      ...(dueDay === undefined ? [] : [{ id: 'due-day', label: t('rent_due_day'), value: String(dueDay) }]),
      ...(schedule?.second_due_day === undefined ? [] : [{ id: 'second-due-day', label: t('rent_second_due_day'), value: String(schedule.second_due_day), lines: [formatMinorAmount(schedule.second_amount_minor!, currency, locale)] }]),
      ...(term.settings.reminders_enabled_at ? [{ id: 'reminders', label: t('lease_rent_reminders'), value: t('on') }] : []),
      ...(term.settings.autopay || term.autopaid ? [{ id: 'autopay', label: t('lease_automatic_payments'), summary: t('lease_autopay_again') }] : []),
    ] }
  }, [statement])
}
