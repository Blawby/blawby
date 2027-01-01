import { parseDate } from '@internationalized/date'
import type { MaybeRefOrGetter } from 'vue'
import { isLodgingConfirmationMode, type LodgingConfirmationMode } from '~/shared/lodging-booking'
import type { PublicProduct } from '~/server/types/products'
import type { PublicProductLocation } from '~/server/utils/public-products'
import type { PublicStayCalendar, PublicStayNight, StayQuote, StayRate } from '~/server/domain/stays'
import type { PublicStayAvailability } from '~/server/utils/public-session-booking'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { AVAILABILITY_PAGE_DAYS, MAX_STAY_NIGHTS, STAY_CALENDAR_DAYS } from '~/shared/bookings'
import { addLocalDays, formatCalendarDate, isValidCalendarDate, isValidInstant, localDateAt } from '~/utils/timezone'
import { getPhoneCountry } from '~/utils/phone'
import { isRecord, normalizeApiError, publicApiMutation, publicApiRequest } from '~/utils/api-clients'
import type { ContactFormState } from '~/components/booking/BookingContactForm.vue'

export interface StayBookingContext {
  product: PublicProduct
  location: PublicProductLocation | null
  /** Whether the stay is paid for on the site; without it the chosen dates go to the host as an enquiry. */
  checkout: boolean
  confirmationMode: LodgingConfirmationMode | null
}

interface StayRequestReceipt {
  activity_path: string
  status: 'pending' | 'confirmed' | 'cancelled'
  request_status: 'awaiting_approval' | 'awaiting_payment' | null
}

/**
 * Booking a place to stay on the site: the guest picks check-in and checkout
 * on the home's public nights, sets the party, sees the server's quote, gives
 * their contact details and either pays or asks the host to approve their
 * request first. The nights come from the home's calendar and the price from the server's
 * quote; nothing here prices or validates a stay on its own.
 */
export function useStayBooking(input: MaybeRefOrGetter<StayBookingContext>) {
  const context = computed(() => toValue(input))
  const { locale, t, localePath } = useI18n()
  const { pageEventId } = useOrganizationConversionTracking()
  const route = useRoute()
  const bookingOpen = ref(false)
  const bookingStep = ref(1)
  const submittedRequest = ref<StayRequestReceipt | null>(null)
  const contactForm = ref<ContactFormState>({ name: '', email: '', phone: '', notes: '', answers: {} })
  // The home's own questions, asked beside the guest's contact details.
  const formQuestions = useFormQuestionState(() => context.value.product.stay, computed({ get: () => contactForm.value.answers, set: (answers) => { contactForm.value.answers = answers } }))
  const defaultPhoneCountry = computed(() => getPhoneCountry(context.value.location?.address?.regionCode)?.code)
  const calendar = ref<PublicStayCalendar | null>(null)
  const calendarPending = ref(false)
  const calendarError = ref('')
  const checkIn = ref<string | null>(null)
  const checkOut = ref<string | null>(null)
  const dateField = ref<'checkIn' | 'checkOut'>('checkIn')
  const adults = ref(1)
  const children = ref(0)
  const infants = ref(0)
  /** The rate the guest chose where the home offers a non-refundable one; the quote prices it. */
  const rate = ref<StayRate>('refundable')
  const quote = ref<StayQuote | null>(null)
  const quotePending = ref(false)
  const bookingError = ref('')
  const submitting = ref(false)
  let requestKey: string | null = null
  let requestFingerprint: string | null = null
  let restoredSelection = false

  const nightsByDate = computed(() => new Map((calendar.value?.nights ?? []).map(night => [night.date, night])))
  const maxGuests = computed(() => {
    const capacity = calendar.value?.home.max_guests ?? context.value.product.stay?.max_guests
    if (capacity === undefined) throw new Error('The home has no guest capacity')
    return capacity
  })
  const currency = computed(() => {
    const code = calendar.value?.home.currency
    return code && isCurrencyCode(code) ? code : null
  })

  const calendarLoads = new Map<string, Promise<void>>()
  const calendarReadByNight = new Map<string, string>()
  let calendarHomeReadAt: string | undefined
  const horizon = computed(() => calendar.value ? addLocalDays(calendar.value.home.today, STAY_CALENDAR_DAYS) : null)

  function loadCalendar(start: string, end: string, refresh = false) {
    const timeZone = context.value.location?.timezone
    if (!timeZone) {
      calendarError.value = 'The home has no timezone'
      return
    }
    const today = localDateAt(new Date(), timeZone)
    const last = addLocalDays(today, STAY_CALENDAR_DAYS)
    const from = start > today ? start : today
    const to = end < last ? end : last
    if (to <= from) return
    if (!refresh) {
      let loaded = true
      for (let day = from; day <= to && loaded; day = addLocalDays(day, 1)) loaded = Boolean(night(day))
      if (loaded) return
    }
    const slug = context.value.product.slug
    const key = `${slug}:${from}:${to}`
    const pending = calendarLoads.get(key)
    if (pending && !refresh) return pending

    calendarPending.value = true
    calendarError.value = ''
    const loading: Promise<void> = publicApiRequest<PublicStayAvailability>(`/api/public/products/${encodeURIComponent(slug)}/availability`, {
      query: { from, to },
      validate: (value): value is PublicStayAvailability => isRecord(value) && value.unit === 'nights'
        && isValidInstant(value.read_at) && isRecord(value.home) && Array.isArray(value.nights),
    }).then((incoming) => {
      if (slug !== context.value.product.slug) return
      const nights = new Map(nightsByDate.value)
      for (const night of incoming.nights) {
        // Concurrent calendar requests can reach D1 in either order.
        const readAt = calendarReadByNight.get(night.date)
        if (readAt && readAt > incoming.read_at) continue
        nights.set(night.date, night)
        calendarReadByNight.set(night.date, incoming.read_at)
      }
      const useIncomingHome = !calendarHomeReadAt || incoming.read_at >= calendarHomeReadAt
      const home = useIncomingHome ? incoming.home : calendar.value!.home
      if (useIncomingHome) calendarHomeReadAt = incoming.read_at
      calendar.value = { home, nights: [...nights.values()].sort((a, b) => a.date.localeCompare(b.date)) }
    }).catch((error) => {
      if (calendarLoads.get(key) === loading && slug === context.value.product.slug) {
        calendarError.value = normalizeApiError(error).message
      }
    }).finally(() => {
      if (calendarLoads.get(key) === loading) calendarLoads.delete(key)
      calendarPending.value = calendarLoads.size > 0
    })
    calendarLoads.set(key, loading)
    return loading
  }

  async function openCalendar(months = 2) {
    const { check_in_date: arrival, check_out_date: departure, stay_edit: mode } = route.query
    const timezone = context.value.location?.timezone
    if (!timezone) {
      calendarError.value = 'The home has no timezone'
      return
    }
    const today = localDateAt(new Date(), timezone)
    const returning = !restoredSelection && ['dates', 'guests'].includes(String(mode))
    const range = returning && isValidCalendarDate(arrival) && isValidCalendarDate(departure)
      && arrival >= today && departure > arrival && departure <= addLocalDays(today, STAY_CALENDAR_DAYS)
      && departure <= addLocalDays(arrival, MAX_STAY_NIGHTS) ? { arrival, departure } : null
    const month = parseDate(range?.arrival ?? today).set({ day: 1 })
    const end = month.add({ months }).toString()
    await loadCalendar(month.toString(), range && range.departure > end ? range.departure : end)
    if (returning) restoreSelection()
  }

  /** A canceled pay-page purchase returns its actual choices; the fresh quote still decides whether they can be booked. */
  function restoreSelection() {
    if (restoredSelection || !['dates', 'guests'].includes(String(route.query.stay_edit))) return
    restoredSelection = true
    bookingOpen.value = true
    bookingStep.value = 1
    const query = route.query
    const party = ['adults', 'children', 'infants'].map(key => typeof query[key] === 'string' && /^(0|[1-9]\d*)$/u.test(query[key]) ? Number(query[key]) : NaN)
    if (!isValidCalendarDate(query.check_in_date) || !isValidCalendarDate(query.check_out_date) || query.check_out_date <= query.check_in_date
      || !nightsByDate.value.has(query.check_in_date) || !nightsByDate.value.has(query.check_out_date)
      || party.some(value => !Number.isSafeInteger(value)) || party[0]! < 1) {
      bookingError.value = t('stay.error_booking_link')
      return
    }
    checkIn.value = query.check_in_date
    checkOut.value = query.check_out_date
    adults.value = party[0]!
    children.value = party[1]!
    infants.value = party[2]!
    if (query.rate === 'non_refundable') rate.value = 'non_refundable'
    dateField.value = 'checkIn'
  }

  function night(date: string): PublicStayNight | null {
    return nightsByDate.value.get(date) ?? null
  }

  /**
   * The days that can end a stay arriving on `from`: every night between is
   * free, the stay meets the arrival night's minimum and maximum, and the
   * day itself is open to departure.
   * The calendar only greys out what the nights already say; the server's quote
   * still decides, and names its reason when it refuses.
   */
  function* checkOuts(from: string) {
    const arrival = night(from)
    if (!arrival) return
    const minimum = arrival.min_stay_arrival
    let nights = 0
    for (let day = from; night(day)?.available; day = addLocalDays(day, 1)) {
      nights++
      if (nights > MAX_STAY_NIGHTS || (arrival.max_stay !== null && nights > arrival.max_stay)) return
      const end = addLocalDays(day, 1)
      const departure = night(end)
      if (nights >= minimum && departure && !departure.closed_to_departure) yield end
    }
  }

  /** A night can start a stay when it is not past, free, open to arrival and some day can end the stay. */
  function canCheckIn(date: string): boolean {
    const value = night(date)
    if (!calendar.value || !horizon.value || date < calendar.value.home.today || !value?.available || value.closed_to_arrival) return false
    if (!checkOuts(date).next().done) return true
    const earliest = addLocalDays(date, value.min_stay_arrival)
    if (earliest > horizon.value) return false
    for (let day = date; day <= earliest; day = addLocalDays(day, 1)) {
      const known = night(day)
      if (!known) return true
      if (day < earliest && !known.available) return false
    }
    return false
  }

  /** The first night a stay can start, or null when no stay fits the calendar's open nights. */
  const firstCheckIn = computed(() => calendar.value?.nights.find(value => canCheckIn(value.date))?.date ?? null)

  const checkOutDates = computed(() => [...(checkIn.value ? checkOuts(checkIn.value) : [])])
  const earliestCheckOut = computed(() => checkOutDates.value[0] ?? null)
  function canCheckOut(date: string): boolean {
    return checkOutDates.value.includes(date)
  }

  /** Nights between check-in and checkout, read from the dates themselves. */
  const nightCount = computed(() => {
    if (!checkIn.value || !checkOut.value) return 0
    let nights = 0
    for (let day = checkIn.value; day < checkOut.value; day = addLocalDays(day, 1)) nights++
    return nights
  })

  /** Calendar clicks edit the field the guest chose, including a completed range. */
  function selectDay(date: string) {
    if (dateField.value === 'checkOut') {
      setCheckOut(date)
      if (checkOut.value === date) dateField.value = 'checkIn'
    } else setCheckIn(date)
  }

  /** A typed or pressed check-in; one that cannot start a stay says why and changes nothing. */
  function setCheckIn(date: string) {
    bookingError.value = ''
    if (!canCheckIn(date)) {
      bookingError.value = checkInHint(date)
      return
    }
    const previousCheckOut = checkOut.value
    checkIn.value = date
    const keepsCheckOut = previousCheckOut !== null && [...checkOuts(date)].includes(previousCheckOut)
    checkOut.value = keepsCheckOut ? previousCheckOut : null
    dateField.value = keepsCheckOut ? 'checkIn' : 'checkOut'
    const end = addLocalDays(date, Math.max(AVAILABILITY_PAGE_DAYS, night(date)!.min_stay_arrival + 1))
    if (!night(end)) void loadCalendar(date, end)
  }

  /** A typed or pressed checkout for the chosen check-in; one that cannot end the stay says why. */
  function setCheckOut(date: string) {
    bookingError.value = ''
    if (canCheckOut(date)) {
      checkOut.value = date
      dateField.value = 'checkOut'
      return
    }
    bookingError.value = checkOutHint(date)
  }

  function checkInHint(date: string): string {
    const arrival = night(date)
    if (arrival?.arrival_refusal) return stayRuleReason(arrival.arrival_refusal)
    if (arrival?.preparation) return stayRuleReason('STAY_PREPARATION_TIME')
    if (!calendar.value || date < calendar.value.home.today || !arrival?.available) return t('dates.date_unavailable')
    if (!canCheckIn(date)) return t('stay.error_no_check_in')
    return ''
  }

  /** Name the restriction, rather than presenting every disabled checkout as a minimum stay. */
  function checkOutHint(date: string): string {
    if (!checkIn.value) return t('stay.select_check_in')
    const arrival = night(checkIn.value)
    const departure = night(date)
    if (date <= checkIn.value || !departure || !arrival) return t('stay.error_no_check_out')
    let nights = 0
    const minimum = arrival.min_stay_arrival
    for (let day = checkIn.value; day < date; day = addLocalDays(day, 1)) {
      const stayed = night(day)
      if (stayed?.preparation) return stayRuleReason('STAY_PREPARATION_TIME')
      if (!stayed?.available) return t('stay.error_unavailable')
      nights++
    }
    if (nights < minimum) return t('stay.min_nights', { count: minimum })
    if (arrival.max_stay !== null && nights > arrival.max_stay) return t('stay.error_max_nights', { count: arrival.max_stay })
    if (nights > MAX_STAY_NIGHTS) return t('stay.error_max_nights', { count: MAX_STAY_NIGHTS })
    if (departure.closed_to_departure) return t('stay.error_no_check_out')
    return ''
  }

  function clearCheckOut() {
    checkOut.value = null
    bookingError.value = ''
    dateField.value = 'checkOut'
  }

  function clearDates() {
    checkIn.value = null
    checkOut.value = null
    bookingError.value = ''
    dateField.value = 'checkIn'
  }

  function stayRuleReason(code: NonNullable<PublicStayNight['arrival_refusal']> | 'STAY_PREPARATION_TIME') {
    return t({
      STAY_OUTSIDE_AVAILABILITY_WINDOW: 'stay.error_availability_window',
      STAY_ADVANCE_NOTICE_REQUIRED: 'stay.error_advance_notice',
      STAY_PREPARATION_TIME: 'stay.error_preparation_time',
    }[code])
  }

  /** The guest-facing words for a refusal the server named by its code. */
  function refusal(error: unknown): string {
    const failure = normalizeApiError(error)
    // The refusal's detail (the rule's limit) travels beside its code.
    const data = isRecord(failure.data.data) ? failure.data.data : failure.data
    const count = typeof data.min_nights === 'number' ? data.min_nights : typeof data.max_nights === 'number' ? data.max_nights : typeof data.max_guests === 'number' ? data.max_guests : null
    switch (failure.code) {
      case 'STAY_OUTSIDE_AVAILABILITY_WINDOW':
      case 'STAY_ADVANCE_NOTICE_REQUIRED':
      case 'STAY_PREPARATION_TIME': return stayRuleReason(failure.code)
      case 'STAY_REQUEST_CHECK_IN_PASSED': return t('stay.error_request_check_in_passed')
      case 'STAY_NIGHTS_UNAVAILABLE': return t('stay.error_unavailable')
      case 'STAY_MIN_NIGHTS': return count === null ? failure.message : t('stay.error_min_nights', { count })
      case 'STAY_MAX_NIGHTS': return count === null ? failure.message : t('stay.error_max_nights', { count })
      case 'STAY_CLOSED_TO_ARRIVAL': return t('stay.error_no_check_in')
      case 'STAY_CLOSED_TO_DEPARTURE': return t('stay.error_no_check_out')
      case 'STAY_TOO_MANY_GUESTS': return count === null ? failure.message : t('stay.max_guests', { count })
      case 'STAY_NON_REFUNDABLE_UNAVAILABLE': return t('stay.non_refundable_no_longer_offered')
      default: return failure.message
    }
  }

  let quoteRun = 0
  async function refreshQuote() {
    quote.value = null
    quotePending.value = false
    // Counted before the dates are checked, so clearing them retires a request in flight.
    const run = ++quoteRun
    if (!checkIn.value || !checkOut.value) return
    quotePending.value = true
    bookingError.value = ''
    try {
      const response = await publicApiRequest<{ quote: StayQuote }>(`/api/public/products/${encodeURIComponent(context.value.product.slug)}/quote`, {
        query: { check_in_date: checkIn.value, check_out_date: checkOut.value, adults: adults.value, children: children.value, infants: infants.value, rate: rate.value },
        validate: (value): value is { quote: StayQuote } => isRecord(value) && isRecord(value.quote) && Number.isSafeInteger(value.quote.total_minor) && Array.isArray(value.quote.nightly)
          && isLodgingConfirmationMode(value.quote.confirmation_mode) && Array.isArray(value.quote.nightly_groups) && isRecord(value.quote.price_summary) && ['stay', 'month'].includes(String(value.quote.price_summary.basis))
          && Number.isSafeInteger(value.quote.price_summary.amount_minor) && Number.isSafeInteger(value.quote.price_summary.display_amount_minor),
      })
      // A later choice replaced this one while it was in flight.
      if (run === quoteRun) quote.value = response.quote
    } catch (error) {
      if (run !== quoteRun) return
      // Dates the home has no non-refundable rate for are priced on its own policy again.
      if (normalizeApiError(error).code === 'STAY_NON_REFUNDABLE_UNAVAILABLE') rate.value = 'refundable'
      else bookingError.value = refusal(error)
    } finally {
      if (run === quoteRun) quotePending.value = false
    }
  }
  watch([checkIn, checkOut, adults, children, infants, rate], () => { void refreshQuote() })

  function money(minor: number, whole = false): string {
    if (!currency.value) throw new Error('The home has no currency')
    return formatMinorAmount(minor, currency.value, locale.value, whole ? 0 : undefined)
  }
  const nightsLabel = (count: number) => count === 1 ? t('stay.one_night') : t('stay.nights_count', { count })
  const dateLabel = (date: string) => formatCalendarDate(date, locale.value, { weekday: 'short', month: 'short', day: 'numeric' })
  const rangeLabel = computed(() => checkIn.value && checkOut.value ? [checkIn.value, checkOut.value].map(date => formatCalendarDate(date, locale.value, { month: 'short', day: 'numeric', year: 'numeric' })).join(' - ') : '')
  const guestsLabel = computed(() => {
    const guests = adults.value + children.value
    return `${guests} ${t(guests === 1 ? 'site.experience_detail.guest' : 'site.experience_detail.guests')}`
  })
  const breakdown = computed(() => quote.value
    ? quote.value.nightly_groups.map(group => ({ label: t('stay.nightly_line', { price: money(group.price_minor), nights: nightsLabel(group.nights) }), amount: money(group.total_minor) }))
    : [])
  /** The refundable deposit the home asks for, which the guest pays the host apart from the quote's total. */
  const depositAmount = computed(() => {
    const minor = context.value.product.stay?.deposit_minor
    return minor ? money(minor) : null
  })
  const priceSummary = computed(() => {
    const current = quote.value
    if (!current) return null
    const summary = current.price_summary
    const monthly = summary.basis === 'month'
    return { headline: money(summary.display_amount_minor, true), amount: money(summary.amount_minor), period: monthly ? t('stay.monthly') : t('stay.for_nights', { nights: nightsLabel(current.nights) }), monthly }
  })

  function openBooking(step: 1 | 2 = quote.value && checkout.value ? 2 : 1) {
    submittedRequest.value = null
    bookingStep.value = step
    if (step === 1) dateField.value = checkIn.value && !checkOut.value ? 'checkOut' : 'checkIn'
    bookingOpen.value = true
  }


  /** What a gift voucher is priced against. */
  const voucherPurchase = computed(() => quote.value ? { title: context.value.product.name,
    purchase: { slug: context.value.product.slug, check_in_date: checkIn.value, check_out_date: checkOut.value, adults: adults.value, children: children.value, infants: infants.value, rate: rate.value } } : undefined)

  async function submitBooking(contact: ContactFormState) {
    if (submitting.value || submittedRequest.value) return
    if (!quote.value || !checkIn.value || !checkOut.value) {
      bookingStep.value = 1
      return
    }
    submitting.value = true
    bookingError.value = ''
    formQuestions.clear()
    try {
      const guest = { name: contact.name.trim(), email: contact.email.trim(), phone: contact.phone?.trim() || null, notes: contact.notes?.trim() || null }
      const confirmationMode = quote.value.confirmation_mode
      const fingerprint = JSON.stringify([context.value.product.id, confirmationMode, checkIn.value, checkOut.value, adults.value, children.value, infants.value, rate.value, guest.name, guest.email, guest.phone, guest.notes, contact.voucher?.code, formQuestions.submission()])
      if (fingerprint !== requestFingerprint) {
        requestKey = crypto.randomUUID()
        requestFingerprint = fingerprint
      }
      type CheckoutResponse = { success: true; status: 'checkout'; payment_id: string; pay_path: string; purchase_claim: string; expires_at: string }
        | (StayRequestReceipt & { success: true })
      const response = await publicApiMutation<CheckoutResponse>(`/api/public/products/${encodeURIComponent(context.value.product.slug)}/book`, {
        method: 'POST',
        body: {
          idempotency_key: requestKey, check_in_date: checkIn.value, check_out_date: checkOut.value,
          adults: adults.value, children: children.value, infants: infants.value, rate: rate.value,
          guest_name: guest.name, guest_email: guest.email, guest_phone: guest.phone, notes: guest.notes, ...formQuestions.submission(), locale: locale.value,
          confirmation_mode: confirmationMode, voucher_code: contact.voucher?.code, tax_minor: contact.voucher?.checkout.tax_minor,
          page_event_id: await pageEventId(),
        },
        validate: (value): value is CheckoutResponse => isRecord(value) && value.success === true
          && (value.status === 'checkout'
            ? typeof value.pay_path === 'string' && value.pay_path.startsWith('/pay/') && typeof value.purchase_claim === 'string'
              && typeof value.payment_id === 'string' && isValidInstant(value.expires_at)
            : typeof value.activity_path === 'string' && value.activity_path.startsWith('/dashboard/account/activity/stay/')
              && (value.status === 'pending' ? value.request_status === 'awaiting_approval' || value.request_status === 'awaiting_payment'
                : (value.status === 'confirmed' || value.status === 'cancelled') && value.request_status === null)),
      })
      if (response.status !== 'checkout') {
        submittedRequest.value = response
        return
      }
      // The site's own pay page; the claim rides in the fragment, which never leaves the browser.
      await navigateTo({ path: response.pay_path, hash: `#${response.purchase_claim}` })
    } catch (error) {
      const failure = normalizeApiError(error)
      // The tax on the stay changed since the guest was shown it: they apply the voucher again and read the new one.
      if (failure.code === 'review_required') contactForm.value.voucher = undefined
      // The home stopped offering the non-refundable rate since it was quoted: the stay is priced at the standard rate again.
      if (failure.code === 'STAY_NON_REFUNDABLE_UNAVAILABLE') {
        rate.value = 'refundable'
        // The re-quote has started, clearing the last message; this one says why the price changed.
        await nextTick()
        bookingError.value = refusal(error)
        bookingStep.value = 1
        return
      }
      // Dates can become a request, or stop being one, after their quote, as when check-in comes inside the home's advance notice: the new quote says which.
      if (failure.code === 'STAY_BOOKING_MODE_CHANGED') {
        void loadCalendar(checkIn.value, checkOut.value, true)
        await refreshQuote()
        if (quote.value) bookingError.value = t(needsApproval.value ? 'stay.error_now_request' : 'stay.error_now_instant')
        else bookingStep.value = 1
        return
      }
      if (failure.code === 'STAY_NIGHTS_UNAVAILABLE') {
        const from = checkIn.value
        const to = checkOut.value
        requestFingerprint = null
        clearDates()
        void refreshQuote()
        bookingStep.value = 1
        bookingError.value = t('stay.error_unavailable')
        if (from && to) void loadCalendar(from, to, true)
        return
      }
      if (failure.code === 'checkout_expired' || failure.code === 'checkout_failed') requestFingerprint = null
      // Changed questions are a review of what was entered, not a failure to retype.
      bookingError.value = formQuestions.handleRefusal(failure) && formQuestions.notice.value ? '' : refusal(error)
      if (failure.code.startsWith('STAY_')) {
        bookingStep.value = 1
        if (checkIn.value && checkOut.value) void loadCalendar(checkIn.value, checkOut.value, true)
        else void openCalendar()
      }
    } finally {
      submitting.value = false
    }
  }

  const checkout = computed(() => context.value.checkout)
  // The quote says whether these dates are a request: every stay at a home that reviews reservations, and a stay longer than the home's maximum or inside its advance notice where it takes requests for one.
  const needsApproval = computed(() => checkout.value && (quote.value?.confirmation_mode ?? context.value.confirmationMode) === 'review')
  usePayPagePreload(() => bookingOpen.value && quote.value !== null && checkout.value && !needsApproval.value)
  const actionLabel = computed(() => t(!checkout.value ? 'stay.send_enquiry' : needsApproval.value ? 'stay.request_to_book' : 'stay.reserve'))
  /** The contact form, told which home, which nights and how many guests the enquiry is about. */
  const enquiryPath = computed(() => {
    const about = [context.value.product.name, rangeLabel.value, quote.value ? guestsLabel.value : ''].filter(Boolean).join(' · ')
    return `${localePath('/contact')}?about=${encodeURIComponent(about)}`
  })

  return {
    checkout, enquiryPath, needsApproval, actionLabel, submittedRequest, voucherPurchase,
    bookingOpen, bookingStep, contactForm, formQuestions, defaultPhoneCountry, calendar, calendarPending, calendarError, checkIn, checkOut, dateField, adults, children, infants, rate, maxGuests,
    quote, quotePending, bookingError, submitting, breakdown, depositAmount, priceSummary, rangeLabel, guestsLabel, nightCount,
    openCalendar, loadCalendar, horizon, night, canCheckIn, canCheckOut, checkInHint, checkOutHint, firstCheckIn, earliestCheckOut, selectDay, setCheckIn, setCheckOut, clearDates, clearCheckOut, openBooking, submitBooking, money, nightsLabel, dateLabel,
  }
}
export type StayBookingController = ReturnType<typeof useStayBooking>
