import { HTTPError, type H3Event } from 'nitro'
import { LEASE_SETUP_STEPS, leaseMoveIn, leaseSetupCompletion, leaseSetupFrom, leaseSetupQuery } from '~/server/domain/lease-setup'
import { requireManager, stayAccessFor } from '~/server/domain/stays'
import { bookingLeafLinks, bookingPane, type BookingDraw } from '~/server/utils/booking-detail-screen'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { agreementLabel } from '~/shared/agreements'
import { platformText } from '~/shared/platform-locales'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { formatCalendarDate, localDateAt } from '~/utils/timezone'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'

type Text = (key: string, values?: Record<string, string | number>) => string
const labels = {
  term: 'lease_term', tenants: 'lease_tenants', host: 'lease_host', rent: 'lease_monthly_rent', deposit: 'lease_security_deposit', 'move-in': 'lease_move_in_costs', document: 'lease_documents',
}

export function leaseChoiceRows(t: Text, destination: (intent: 'send' | 'store') => string): CatalogRow[] {
  return [
    { id: 'send', label: t('send_for_signing'), icon: 'i-lucide-pen-line', to: destination('send') },
    { id: 'store', label: t('store_a_signed_lease'), icon: 'i-lucide-file-check', to: destination('store') },
  ]
}

/** `draft` is the intent of the packet already uploaded or chosen: that choice goes back to its setup, with its file and answers. */
export function leaseEntryDocument({ back, bookingChild }: ReturnType<typeof bookingLeafLinks>, t: Text, choose: boolean, draft?: 'send' | 'store'): CatalogScreenDocument {
  const resume = bookingChild('agreement/setup/summary')
  return { title: t('add_a_lease'), presentation: dashboardPresentation, fields: [], back_to: choose ? bookingChild('agreement') : back,
    ...(choose ? { rows: leaseChoiceRows(t, intent => intent === draft ? resume : bookingChild('agreement/prepare', { phase: 'document', intent })) }
      // Sending or storing a lease stays one step from the stay; the guided setup is for writing one up.
      : { lead: t('no_lease_yet'), rows: leaseChoiceRows(t, intent => intent === draft ? resume : bookingChild('agreement/prepare', intent === 'store' ? { intent } : {})),
          pinned_action: { id: 'add', label: t('add_a_lease'), to: bookingChild('agreement/start') } }) }
}

export function leaseSetupPane(event: H3Event, slug: string, bookingId: string, step: string) {
  return bookingPane(event, slug, bookingId, async draw => {
    requireManager(await stayAccessFor(memberAccessPrincipal(draw.member.organization, { env: draw.member.env, event })))
    return setupDocument(event, slug, bookingId, step, draw)
  }, [leaseSetupQuery(BATCH_VIEWER.organization, bookingId)])
}

function setupDocument(event: H3Event, slug: string, bookingId: string, step: string, { rows, read, query, member }: BookingDraw): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const facts = leaseSetupFrom(rows[0]?.results[0])
  const setup = facts.lease_setup
  const { bookingChild } = bookingLeafLinks(event, slug, bookingId, query.get('back'))
  const to = (id: string, review = false) => bookingChild(`agreement/setup/${id}`, review ? { review: 'true' } : {})
  const document = setup.document
  const upload = (review = false) => bookingChild('agreement/prepare', { phase: 'document', intent: document?.intent ?? 'send', ...(review && { review: 'true' }) })
  const org = encodeURIComponent(slug)
  const path = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`
  const conversation = 'conversation_id' in read.booking ? read.booking.conversation_id : null
  const currency = facts.currency
  if (!conversation || !isCurrencyCode(currency)) throw new HTTPError({ statusCode: 404, message: t('this_booking_has_no_agreement_you_can_manage') })
  const money = (minor: number) => formatMinorAmount(minor, currency, locale)
  const major = (minor: number | null) => minor === null ? '' : minorAmountToMajor(minor, currency)
  const date = (day: string) => formatCalendarDate(day, locale)
  const moveIn = leaseMoveIn(facts)
  const common = { presentation: dashboardPresentation, fields: [], rows: [] }
  if (step === 'summary') {
    const completed = leaseSetupCompletion(facts)
    const values = {
      term: setup.term === 'monthly' ? `${t('lease_month_to_month')} · ${date(facts.check_in_date)}` : `${date(facts.check_in_date)} – ${date(facts.check_out_date)}`,
      tenants: [facts.guest_name, ...setup.additional_tenants?.map(person => person.name) ?? []].filter(Boolean).join(', '),
      host: [member.session.user.name, setup.co_owner?.name].filter(Boolean).join(', '),
      rent: facts.monthly_rate_minor === null ? '' : money(facts.monthly_rate_minor),
      deposit: money(moveIn.deposit_minor), 'move-in': moveIn.total_minor === null ? '' : money(moveIn.total_minor),
      document: document?.source === 'uploaded' ? document.file_name : document?.source === 'template' ? t('lease_template') : '',
    }
    const canContinue = Object.values(completed).every(Boolean) && document !== undefined
    const agreement = bookingChild('agreement')
    const label = t('continue')
    const continueAction = document?.intent === 'store' ? { action: { kind: 'request' as const, label, return_to: agreement,
      requests: [{ path: `/api/messages/${encodeURIComponent(conversation)}/agreement/store`, method: 'POST' as const, body: { lease_packet: true, lease_version: facts.version } }] } }
      : { to: bookingChild('agreement/prepare', { phase: 'fields' }) }
    return { ...common, title: t('lease_summary'), back_to: to('move-in'),
      rows: [...([...LEASE_SETUP_STEPS, 'document'] as const).map(id => {
        const complete = completed[id === 'move-in' ? 'move_in' : id]
        return { id, label: t(labels[id]), summary: values[id], open_label: t('edit'),
          note: { label: t(complete ? 'lease_complete' : 'lease_needs_info'), status: complete ? 'success' as const : 'warning' as const }, to: id === 'document' ? upload(true) : to(id, true) }
      }),
      ...[...(document?.intent === 'send' ? ['lease_signers_promise'] : []), 'lease_amounts_promise'].map(id => ({ id, label: t(id) }))],
      pinned_action: { id: 'continue', label, ...(canContinue ? continueAction : { disabled: true }) } }
  }
  const index = LEASE_SETUP_STEPS.findIndex(id => id === step)
  const id = LEASE_SETUP_STEPS[index]
  if (!id) throw new HTTPError({ statusCode: 404, message: t('this_booking_has_no_agreement_you_can_manage') })
  const review = query.get('review') === 'true'
  const title = t(labels[id])
  const next = t(review ? 'save' : 'next')
  const back = review ? to('summary') : index === 0 ? upload() : to(LEASE_SETUP_STEPS[index - 1]!)
  const onward = to(review ? 'summary' : LEASE_SETUP_STEPS[index + 1] ?? 'summary')
  const today = localDateAt(new Date(), facts.timezone)
  const text = (key: string, label: string, value: string, kind: 'text' | 'email' = 'text'): CatalogField => ({ key, label: t(label), value, kind, trim: true, max_length: kind === 'email' ? 254 : 120 })
  const amount = (key: string, label: string, value: number | null): CatalogField => ({ key, label: t(label), value: major(value), kind: 'money', suffix: currency, minor_digits: currencyFractionDigits(currency) })
  const when = (field: string, value: string) => ({ field, values: [value] })
  const records = (key: string, label: string, value: unknown, columns: NonNullable<CatalogField['records']>['columns'], addLabel: string): CatalogField => ({
    key, label: t(label), kind: 'records', value: JSON.stringify(value), optional: true,
    records: { columns, item_label: t('lease_item_number', { value_1: '{value_1}' }), remove_label: t('remove'), add_label: t(addLabel) },
  })
  // The document the stay carries now says why its terms stand: out for signature, signed by everyone, or a stored signed copy.
  const status = 'agreement' in read.booking ? read.booking.agreement?.status : undefined
  const outReason = status === 'signed' ? 'lease_locked_signed' : status === 'stored' ? 'lease_locked_stored' : 'lease_locked_signing'
  // A term that is out in a lease, or rent that is already in use, is shown and passed; its change path is elsewhere.
  if ((facts.out && (id === 'term' || id === 'rent' || id === 'deposit' || id === 'move-in')) || (facts.rent_locked && id === 'rent')) {
    const shown: Record<string, CatalogRow[]> = {
      term: [{ id: 'start', label: t('lease_start_date'), value: date(facts.check_in_date) },
        { id: 'end', label: t('lease_end_date'), value: facts.month_to_month ? t('lease_month_to_month') : date(facts.check_out_date) }],
      rent: [...(facts.monthly_rate_minor === null ? [] : [{ id: 'rate', label: t('lease_monthly_rent'), value: money(facts.monthly_rate_minor) }]),
        ...(facts.rent_due_day ? [{ id: 'due', label: t('lease_rent_due_day'), value: String(facts.rent_due_day) }] : [])],
      deposit: [{ id: 'deposit', label: t('lease_security_deposit'), value: money(moveIn.deposit_minor) }],
      'move-in': moveIn.fees.map((fee, position) => ({ id: `fee-${position}`, label: fee.note, value: money(fee.amount_minor) })),
    }
    const change: CatalogRow = facts.out ? { id: 'change', label: agreementLabel('stay', true, locale), icon: 'i-lucide-file-text', to: bookingChild('agreement') }
      : { id: 'change', label: t('lease_change_rent'), icon: 'i-lucide-pencil', to: bookingChild('payment', { rent_action: 'terms' }) }
    return { ...common, title, back_to: back, lead: t(facts.out ? outReason : 'lease_locked_rent'), rows: [...shown[id]!, change],
      pinned_action: { id: 'continue', label: next, to: onward } }
  }
  const fields: CatalogField[] = []
  const preview: CatalogRow[] = []
  // Correcting who signs a lease that is already out does not change the document already sent.
  let lead: string | undefined = facts.out && (id === 'tenants' || id === 'host') && status === 'signing' ? t('lease_change_signers') : undefined
  switch (id) {
    case 'term':
      fields.push({ key: 'term', label: title, hide_label: true, kind: 'radio', value: setup.term ?? (facts.rent_schedule?.last_due_on === null ? 'monthly' : 'fixed'), choices: [
        { value: 'fixed', label: t('lease_fixed_term') }, { value: 'monthly', label: t('lease_month_to_month') },
      ] }, { key: 'check_in_date', label: t('lease_start_date'), kind: 'date', value: facts.check_in_date, today },
      { key: 'one_year', label: t('lease_set_one_year'), kind: 'toggle', value: 'false', inline_toggle: true, visible_when: [when('term', 'fixed')] },
      { key: 'check_out_date', label: t('lease_end_date'), kind: 'date', value: facts.check_out_date, today, not_before: { field: 'check_in_date', days: 28 },
        visible_when: [when('term', 'fixed'), when('one_year', 'false')] })
      break
    case 'tenants':
      fields.push(text('guest_name', 'full_name', facts.guest_name ?? ''), text('guest_email', 'email', facts.guest_email ?? '', 'email'),
        records('additional_tenants', 'lease_additional_tenants', setup.additional_tenants ?? [], [{ key: 'name', label: t('full_name'), kind: 'text' }, { key: 'email', label: t('email'), kind: 'text' }], 'lease_add_tenant'))
      break
    case 'host':
      preview.push({ id: 'primary-host', group: 'preview', avatar: true, label: member.session.user.name, summary: member.session.user.email, image: member.session.user.image ?? null })
      fields.push({ key: 'has_co_owner', label: t('lease_co_owner_question'), kind: 'toggle', value: String(Boolean(setup.co_owner)), inline_toggle: true },
        { ...text('co_owner.name', 'full_name', setup.co_owner?.name ?? ''), visible_when: [when('has_co_owner', 'true')] },
        { ...text('co_owner.email', 'email', setup.co_owner?.email ?? '', 'email'), visible_when: [when('has_co_owner', 'true')] })
      break
    case 'rent':
      lead = t('lease_rent_fees_later')
      fields.push(amount('monthly_rate_minor', 'amount', facts.monthly_rate_minor),
        { key: 'rent_due_day', label: t('lease_rent_due_day'), kind: 'number', whole_number: true, min: 1, max: 31, value: String(facts.rent_due_day ?? 1) },
        { key: 'first_period', label: t('lease_first_month'), kind: 'radio', value: facts.rent_schedule?.first_period ?? 'prorate', choices: [
          { value: 'prorate', label: t('lease_prorate_days') }, { value: 'full', label: t('lease_full_month') },
        ] })
      break
    case 'deposit':
      lead = document?.source === 'uploaded' ? t('lease_confirm_deposit') : undefined
      fields.push({ ...amount('deposit_minor', 'amount', facts.deposit_minor), optional: true, empty_as_null: true })
      if ('deposit' in read.booking && read.booking.deposit && 'deposit_nonrefundable_minor' in read.booking.deposit) {
        const nonrefundable = read.booking.deposit.deposit_nonrefundable_minor
        fields.push({ ...amount('deposit_nonrefundable_minor', 'lease_nonrefundable_part', typeof nonrefundable === 'number' ? nonrefundable : null), optional: true, empty_as_null: true })
      }
      break
    case 'move-in':
      if (moveIn.total_minor !== null && moveIn.rent_minor !== null) preview.push(
        { id: 'rent', group: 'preview', label: t('lease_first_month'), value: money(moveIn.rent_minor) },
        { id: 'deposit', group: 'preview', label: t('lease_security_deposit'), value: money(moveIn.deposit_minor) },
        ...moveIn.fees.map((fee, position) => ({ id: `fee-${position}`, group: 'preview', label: fee.note, value: money(fee.amount_minor) })),
        { id: 'total', group: 'preview', label: t('total'), value: money(moveIn.total_minor) },
      )
      fields.push(records('move_in_fees', 'lease_one_time_fees', moveIn.fees.map(fee => ({ ...fee, amount_minor: major(fee.amount_minor) })), [
        { key: 'note', label: t('description'), kind: 'text' }, { key: 'amount_minor', label: t('amount'), kind: 'money', suffix: currency, minor_digits: currencyFractionDigits(currency) },
      ], 'lease_add_fee'))
      break
  }
  return { ...common, title, fields, rows: preview, ...(preview.length > 0 && { groups: [{ id: 'preview', label: '', before_fields: true }] }),
    require_valid_save: true, allow_unchanged: true, save_label: next, back_to: back, back_label: t('back'),
    setup_progress_label: t('setup_progress'), setup_step: { id, title, detail: lead, position: index + 1, total: LEASE_SETUP_STEPS.length,
      progress: t('step_value_1_of_value_2', { value_1: index + 1, value_2: LEASE_SETUP_STEPS.length }), fields: fields.map(field => field.key) },
    commit: { kind: 'submit_request', path: `${path}/${id === 'deposit' ? 'deposit' : 'lease-setup'}?org=${org}`, method: 'PUT',
      base: id === 'deposit' ? { lease_version: facts.version } : { step: id, version: facts.version }, return_to: onward },
  }
}
