import type { NotificationFact, NotificationMessage } from './messages'
import type { ProductKind } from '~/shared/product-details'
import { platformLocale, platformText } from '~/shared/platform-locales'
import { formatPhone } from '~/utils/phone'
import { formatFormAnswer, type FormAnswerSnapshot } from '~/shared/form-questions'
import { depositLabelKey, depositTermsKey } from '~/shared/deposits'
import { bookedPolicyTerms, type StayBookedPolicy } from '~/shared/stay-cancellation'
import { subjectExcerpt } from './events'

/**
 * Guest-facing and account mail. Email only: a guest has no account, no
 * preference and no WhatsApp number we are allowed to message unprompted.
 *
 * Purpose describes the email independently of the category used for a
 * signed-in person's preferences. Guest confirmations go directly to the
 * contact who made the request, without consulting an account's preferences.
 */

// A fact the message has is stated as it is; one it genuinely lacks is null and
// left out. Nothing is dropped for being blank or written in for being absent.
function fact(key: string, label: string, value: string | null): NotificationFact | null {
  return value === null ? null : { key, label, value: value.trim() }
}

function facts(...entries: Array<NotificationFact | null>): NotificationFact[] {
  return entries.filter((entry): entry is NotificationFact => entry !== null)
}

/** A guest's subject: the event in their language, then what, when and how many — "Booking confirmed: Wheel class - Clay Studio @ Dec 10, 11:00 AM · 2 guests". */
function guestSubject(event: string, what: string | null, when: string | null, ...more: Array<string | null>): string {
  const dated = when ? [what, when].filter(Boolean).join(' @ ') : what
  return `${event}: ${[dated, ...more].filter(Boolean).join(' · ')}`
}

export function verifyEmailMessage(input: { verificationUrl: string }): NotificationMessage {
  return {
    subject: 'Verify your Blawby email address',
    title: 'Verify your email',
    preheader: 'Confirm your address to finish setting up your Blawby account.',
    hero: null,
    intro: 'Confirm your email address to finish setting up your account and keep your sign-in secure.',
    facts: [],
    primaryAction: { url: input.verificationUrl, label: 'Verify email' },
    sections: [
      {
        title: 'Security notice',
        body: "This verification link is intended only for you. If you didn't create an account, you can safely ignore this email.",
      },
    ],
    finePrint: 'If you did not create this account, you can ignore this email.',
    emailPurpose: 'transactional',
    emailReason: 'You received this email because this address was used to create a Blawby account.',
    category: 'account_security',
  }
}

export function signInCodeMessage(input: { otp: string; locale: string; recovery: boolean }): NotificationMessage {
  const text = (key: string) => platformText(input.locale, `cms.${key}`)
  const reason = text(input.recovery ? 'notification_code_reason' : 'invitation_code_reason')
  return {
    subject: text('invitation_code_subject'),
    title: text('verification_code'),
    preheader: reason,
    hero: null,
    intro: input.otp,
    facts: [],
    emailPurpose: 'transactional',
    emailReason: reason,
    category: 'account_security',
  }
}

export function resetPasswordMessage(input: { resetUrl: string }): NotificationMessage {
  return {
    subject: 'Reset your Blawby password',
    title: 'Reset your password',
    preheader: 'Choose a new Blawby password.',
    hero: null,
    intro: 'We received a request to reset your password. The link below is secure and single-use.',
    facts: [],
    primaryAction: { url: input.resetUrl, label: 'Choose a new password' },
    sections: [
      {
        title: 'Security notice',
        body: "If you didn't request a password reset, no changes have been made to your account. You can safely ignore this email.",
      },
    ],
    finePrint: 'If you did not request this, you can ignore this email — your password stays as it is.',
    emailPurpose: 'transactional',
    emailReason: 'You received this email because a password reset was requested for your Blawby account.',
    category: 'account_security',
  }
}

export function organizationInviteMessage(input: {
  organizationName: string
  inviterName: string
  roleLabel: string
  inviteUrl: string
  /** When the invitation stops working, as the invitee reads it. */
  expires: string
}): NotificationMessage {
  return {
    subject: `${input.inviterName} invited you to join ${input.organizationName} on Blawby as ${input.roleLabel} · accept by ${input.expires}`,
    title: `You're invited to ${input.organizationName}`,
    preheader: `${input.inviterName} invited you to join ${input.organizationName} on Blawby. The invitation expires ${input.expires}.`,
    hero: null,
    facts: facts(
      fact('invitedBy', 'Invited by', input.inviterName),
      fact('organization', 'Organization', input.organizationName),
      fact('role', 'Role', input.roleLabel),
      fact('expires', 'Expires', input.expires),
    ),
    primaryAction: { url: input.inviteUrl, label: 'Accept invitation' },
    finePrint: `Accept by ${input.expires}; after that, ask ${input.inviterName} for a new invitation. Not expecting this? You can ignore it.`,
    emailPurpose: 'transactional',
    emailReason: `You received this email because ${input.inviterName} invited you to join ${input.organizationName} on Blawby.`,
    category: 'account_security',
  }
}

export interface GuestBookingInput {
  locale?: string
  guestName: string
  organizationName: string
  organizationLogoUrl?: string | null
  productTitle?: string | null
  date: string
  time: string
  partySize: string
  partyLabel?: string | null
  locationName?: string | null
  notes?: string | null
  contactPhone?: string | null
  contactEmail?: string | null
  /** The guest's receipt on the business's site: what they booked, paid and can cancel. */
  receiptUrl?: string | null
  /** Account management is supplied only for the actual canonical buyer-owned activity. */
  manageUrl?: string | null
  /** What the guest paid on the site, formatted; absent when nothing was paid online. */
  paid?: string | null
  /** The booked offering or location's authentic image, when available. */
  heroImageUrl?: string | null
}

function guestLocale(input: { locale?: string }) {
  const locale = platformLocale(input.locale ?? 'en')
  if (!locale) throw new Error('Guest email language is not supported')
  return locale
}

function manageAction(input: { locale?: string; manageUrl?: string | null }) {
  return input.manageUrl ? { url: input.manageUrl, label: guestLocale(input).messages['booking.manage']! } : undefined
}

function guestVisitFacts(input: GuestBookingInput): NotificationFact[] {
  const labels = guestLocale(input).messages
  return facts(
    fact('what', labels[input.productTitle ? 'booking.receipt' : 'site.experience_detail.meeting_point']!, input.productTitle ?? input.locationName ?? null),
    input.productTitle ? fact('location', labels['site.experience_detail.meeting_point']!, input.locationName ?? null) : null,
    fact('date', labels['site.reservation_cancel.date']!, input.date),
    fact('time', labels['site.reservation_cancel.time']!, input.time),
    fact('partySize', input.partyLabel ?? labels['site.experience_detail.party_size']!, input.partySize),
    fact('notes', labels['site.experience_detail.special_requests']!, input.notes ?? null),
    fact('total', labels['payment.paid']!, input.paid ?? null),
  )
}

/** What was booked, and with whom: "Dining room - Proof", or "Tables at Ember & Slice" where the title names the business already. */
export function visitWhat(productTitle: string, organizationName: string): string {
  return productTitle.includes(organizationName) ? productTitle : `${productTitle} - ${organizationName}`
}

/** The refundable deposit the guest still pays apart from the price; none when none is asked for or some was received. */
export interface GuestDepositDue { kind: ProductKind; amount: string }

function depositSection(labels: Record<string, string>, deposit: GuestDepositDue | null) {
  return deposit ? [{ title: `${labels[depositLabelKey(deposit.kind)]} · ${deposit.amount}`, body: labels[depositTermsKey(deposit.kind)]! }] : []
}

function contactSection(input: GuestBookingInput) {
  const details = [input.contactPhone && formatPhone(input.contactPhone), input.contactEmail].filter(Boolean).join(' · ')
  return details
    ? [{ title: guestLocale(input).messages['site.contact_page.contact_us']!, body: details }]
    : []
}

/**
 * The guest's own word for what they booked, in their language: a table is a
 * reservation, anything else a booking. The caller reads it from the booking's
 * presentation (server/utils/booking-presentation), never from the vertical alone.
 */
export type GuestBookingWording = 'booking' | 'reservation' | 'stay'

export function guestBookingReceivedMessage(input: GuestBookingInput & { productTitle: string; status?: 'pending' | 'confirmed'; wording: GuestBookingWording; deposit: GuestDepositDue | null }): NotificationMessage {
  const locale = guestLocale(input)
  const reservation = input.wording === 'reservation'
  const event = locale.messages[input.status === 'pending' ? 'booking.request_received' : reservation ? 'reservations.confirmed' : 'booking.confirmed']!
  return {
    locale: locale.locale,
    subject: guestSubject(event, visitWhat(input.productTitle, input.organizationName), [input.date, input.time].filter(Boolean).join(' '), input.partySize),
    title: input.status === 'pending' ? locale.messages['booking.request_received']!
      : reservation ? locale.messages['email.subject.reservation_confirmed']!.replace('{place}', input.organizationName) : locale.messages['booking.confirmed']!,
    preheader: [input.productTitle, input.date, input.time].filter(Boolean).join(' · '),
    hero: input.heroImageUrl ? { imageUrl: input.heroImageUrl, alt: input.productTitle } : null,
    intro: input.status === 'pending' ? locale.messages['booking.pending_message']! : undefined,
    facts: guestVisitFacts(input),
    primaryAction: input.receiptUrl ? { url: input.receiptUrl, label: locale.messages['booking.receipt']! } : manageAction(input),
    secondaryAction: input.receiptUrl ? manageAction(input) : undefined,
    sections: [...depositSection(locale.messages, input.deposit), ...contactSection(input)],
    emailPurpose: 'transactional',
    emailReason: locale.messages[reservation ? 'email.reason.reservation' : 'email.reason.booking']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export interface GuestStayInput {
  locale?: string
  guestName: string
  organizationName: string
  organizationLogoUrl: string | null
  homeName: string
  /** The nights as one range, in the guest's language: "Dec 23 – 25, 2026". */
  dates: string
  checkIn: string
  checkOut: string
  nights: string
  guests: string
  total: string
  cancellation_policy?: StayBookedPolicy | null
  deposit: GuestDepositDue | null
  checkInInstructions: string | null
  contactPhone: string | null
  contactEmail: string | null
  heroImageUrl: string | null
  /** The stay on the business's site. */
  receiptUrl: string | null
  manageUrl?: string | null
}

/** The guest's confirmation of a stay they booked and paid for on the site. */
export function guestStayConfirmedMessage(input: GuestStayInput): NotificationMessage {
  const locale = guestLocale(input)
  const labels = locale.messages
  return {
    locale: locale.locale,
    subject: guestSubject(labels['reservations.confirmed']!, `${input.homeName} - ${input.organizationName}`, input.dates,
      labels['stay.nights_count']!.replace('{count}', input.nights), `${labels['stay.guests']}: ${input.guests}`),
    title: labels['email.subject.reservation_confirmed']!.replace('{place}', input.homeName),
    preheader: `${input.homeName} · ${input.checkIn} – ${input.checkOut}`,
    hero: input.heroImageUrl ? { imageUrl: input.heroImageUrl, alt: input.homeName } : null,
    facts: facts(
      fact('what', labels['stay.your_stay']!, input.homeName),
      fact('checkIn', labels['stay.check_in']!, input.checkIn),
      fact('checkOut', labels['stay.check_out']!, input.checkOut),
      fact('nights', labels['stay.nights']!, input.nights),
      fact('partySize', labels['stay.guests']!, input.guests),
      fact('total', labels['payment.paid']!, input.total),
      fact('rate', labels['stay.cancellation_policy']!, input.cancellation_policy === 'non_refundable' ? bookedPolicyTerms(input.cancellation_policy, 'guest', locale.locale).label : null),
    ),
    primaryAction: input.receiptUrl ? { url: input.receiptUrl, label: labels['stay.arrival_guide']! } : manageAction(input),
    secondaryAction: input.receiptUrl ? manageAction(input) : undefined,
    sections: [
      ...depositSection(labels, input.deposit),
      ...(input.checkInInstructions ? [{ title: labels['stay.check_in_instructions']!, body: input.checkInInstructions }] : []),
      ...contactSection({ ...input, date: input.checkIn, time: '', partySize: input.guests }),
    ],
    emailPurpose: 'transactional',
    emailReason: labels['email.reason.stay']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function guestBookingCancelledMessage(input: GuestBookingInput & { productTitle: string; wasConfirmed: boolean; wording: GuestBookingWording }): NotificationMessage {
  const locale = guestLocale(input)
  // A stay is a reservation of its home; a table reservation is at the business.
  const reservation = input.wording !== 'booking'
  const event = locale.messages[reservation ? 'site.reservation_cancel.cancelled_title' : 'site.experience_cancel.cancelled_title']!
  return {
    locale: locale.locale,
    subject: guestSubject(event, visitWhat(input.productTitle, input.organizationName), [input.date, input.time].filter(Boolean).join(' '), input.partySize),
    title: event,
    preheader: `${input.productTitle} · ${input.date} · ${input.time}`,
    hero: null,
    facts: guestVisitFacts(input),
    primaryAction: manageAction(input),
    sections: contactSection(input),
    emailPurpose: 'transactional',
    emailReason: locale.messages[reservation ? 'email.reason.reservation_cancelled' : 'email.reason.booking_cancelled']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function guestContactReceivedMessage(input: {
  locale?: string
  guestName: string
  organizationName: string
  organizationLogoUrl: string | null
  subject: string | null
  productTitle: string | null
  message: string
  /** The guest's answers to the inquiry questions, in the wording they answered. */
  answers?: FormAnswerSnapshot[]
  consentAcknowledged: boolean
}): NotificationMessage {
  const locale = guestLocale(input)
  const labels = locale.messages
  const words = { yes: labels['forms.yes']!, no: labels['forms.no']! }
  const answered = (input.answers ?? []).map(answer => `${answer.label}: ${formatFormAnswer(answer, words)}`).join('\n')
  return {
    locale: locale.locale,
    subject: guestSubject(labels['site.contact_page.confirmed_title']!, [input.organizationName, input.subject].filter(Boolean).join(' - '), null, input.productTitle, subjectExcerpt(input.message)),
    title: labels['site.contact_page.confirmed_title']!,
    preheader: input.organizationName,
    hero: null,
    facts: facts(
      fact('subject', labels['site.contact_page.what_about']!, input.subject),
      fact('productTitle', labels['booking.service']!, input.productTitle),
      input.consentAcknowledged ? fact('consent', labels['legal.privacy']!, '✓') : null,
    ),
    sections: [
      ...(input.message ? [{ title: labels['site.contact_page.your_message']!, body: input.message }] : []),
      ...(answered ? [{ title: labels['forms.your_answers']!, body: answered }] : []),
    ],
    emailPurpose: 'transactional',
    emailReason: labels['email.reason.contact']!.replace('{organization}', input.organizationName),
    category: 'messages',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function guestThreadReplyMessage(input: {
  locale?: string
  organizationName: string
  organizationLogoUrl: string | null
  body: string
  photos?: Array<{ imageUrl: string; alt: string }>
  manageUrl?: string | null
}): NotificationMessage {
  const locale = guestLocale(input)
  const photos = input.photos ?? []
  const from = locale.messages['email.subject.message_from']!.replace('{name}', input.organizationName)
  return {
    locale: locale.locale,
    subject: input.body.trim() ? `${from}: ${subjectExcerpt(input.body)}` : from,
    title: from,
    preheader: input.body ? input.body.slice(0, 120) : `${input.organizationName} sent ${photos.length === 1 ? 'a photo' : `${photos.length} photos`}`,
    hero: null,
    facts: [],
    quote: { author: input.organizationName, body: input.body, photos },
    primaryAction: manageAction(input),
    finePrint: 'Reply to this email and your message goes straight back to the same conversation.',
    emailPurpose: 'transactional',
    emailReason: locale.messages['email.reason.reply']!.replace('{organization}', input.organizationName),
    category: 'messages',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function guestThreadStatusMessage(input: {
  locale?: string
  organizationName: string
  organizationLogoUrl: string | null
  /** The event and every detail of it; the heading is the event alone. */
  subject: string
  heading: string
  body: string
  actionUrl?: string | null
  actionLabel?: string | null
  manageUrl?: string | null
}): NotificationMessage {
  const locale = guestLocale(input)
  return {
    locale: locale.locale,
    subject: input.subject,
    title: input.heading,
    preheader: input.body.slice(0, 120),
    hero: null,
    intro: input.body,
    facts: [],
    primaryAction: input.actionUrl && input.actionLabel ? { url: input.actionUrl, label: input.actionLabel } : manageAction(input),
    secondaryAction: input.actionUrl && input.actionLabel ? manageAction(input) : undefined,
    emailPurpose: 'transactional',
    emailReason: locale.messages['email.reason.booking_update']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function bookingChangeProposalMessage(input: {
  locale?: string
  guestName: string
  organizationName: string
  organizationLogoUrl: string | null
  /** The event and every detail of it; the heading is the event alone. */
  subject: string
  heading: string
  intro: string
  rows: Array<[string, string]>
  actionUrl?: string | null
  actionLabel?: string | null
  manageUrl?: string | null
}): NotificationMessage {
  const locale = guestLocale(input)
  return {
    locale: locale.locale,
    subject: input.subject,
    title: input.heading,
    preheader: input.intro.slice(0, 120),
    hero: null,
    intro: input.intro,
    facts: input.rows.map(([label, value], index) => ({ key: `row-${index}`, label, value })),
    primaryAction: input.actionUrl && input.actionLabel ? { url: input.actionUrl, label: input.actionLabel } : manageAction(input),
    secondaryAction: input.actionUrl && input.actionLabel ? manageAction(input) : undefined,
    emailPurpose: 'transactional',
    emailReason: locale.messages['email.reason.booking_change']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

export function reviewRequestMessage(input: {
  guestName: string
  organizationName: string
  locationName: string | null
  visitAt: string
  partySize: string
  partyLabel?: string
  reviewUrl: string
  organizationLogoUrl?: string | null
  productKind?: ProductKind
  productTitle?: string | null
}): NotificationMessage {
  const kind = input.productKind
  let title: string
  let preheader: string
  let intro: string
  let visit: string

  if (kind === 'table') {
    visit = `your meal at ${input.organizationName}`
    title = `${input.guestName}, thank you for dining with us at ${input.organizationName}`
    preheader = `We'd love to hear how your meal was.`
    intro = `Thank you for dining with us, ${input.guestName}. Whether it was a favorite dish or a quick thought, a couple of lines helps other diners know what to expect.`
  } else if (kind === 'service') {
    visit = `your consultation with ${input.organizationName}`
    title = `${input.guestName}, thank you for consulting with ${input.organizationName}`
    preheader = `We'd appreciate your feedback on our consultation.`
    intro = `Thank you for speaking with us, ${input.guestName}. A few words about your experience helps our legal team and future clients.`
  } else if (kind === 'stay') {
    visit = `your stay at ${input.organizationName}`
    title = `${input.guestName}, thank you for staying with us at ${input.organizationName}`
    preheader = `We'd love to hear how your stay went.`
    intro = `Thank you for staying with us, ${input.guestName}. A few lines about your stay helps future guests and helps us keep improving.`
  } else if (kind === 'experience') {
    visit = `${input.productTitle ?? 'your experience'} at ${input.organizationName}`
    title = `${input.guestName}, thank you for joining us at ${input.organizationName}`
    preheader = `We'd love to hear how your experience was.`
    intro = `Thank you for joining us for ${input.productTitle ?? 'your session'}, ${input.guestName}. A couple of lines helps other guests know what to expect.`
  } else {
    visit = `your visit to ${input.organizationName}`
    title = `${input.guestName}, thank you for visiting ${input.organizationName}`
    preheader = `${input.organizationName} would love to hear how everything went.`
    intro = `Thanks for visiting, ${input.guestName}. A couple of lines helps other guests know what to expect.`
  }

  return {
    subject: `${input.guestName}, how was ${visit} on ${input.visitAt}? Leave a review`,
    title,
    preheader,
    hero: null,
    organizationLogoUrl: input.organizationLogoUrl,
    intro,
    facts: facts(
      fact('visitAt', 'Visit', input.visitAt),
      fact('partySize', input.partyLabel ?? 'Party size', input.partySize),
      fact('location', 'Location', input.locationName),
    ),
    primaryAction: { url: input.reviewUrl, label: 'Leave a review' },
    emailPurpose: 'transactional',
    emailReason: `You received this follow-up after your visit to ${input.organizationName}.`,
    category: 'review_requests',
    organizationName: input.organizationName,
  }
}

export function articleAnnouncementMessage(input: {
  organizationName: string
  title: string
  summary: string | null
  bodyMarkdown: string
  coverImageUrl: string | null
  articleUrl: string
}): NotificationMessage {
  return {
    subject: input.title,
    title: input.title,
    preheader: input.summary ?? input.title,
    hero: input.coverImageUrl ? { imageUrl: input.coverImageUrl, alt: '' } : null,
    intro: input.summary ?? undefined,
    body: input.bodyMarkdown,
    facts: [],
    primaryAction: { url: input.articleUrl, label: 'Read the article' },
    emailPurpose: 'promotional',
    emailReason: `You receive ${input.organizationName}’s newsletter.`,
    organizationName: input.organizationName,
    category: 'product_news',
  }
}

export interface GuestOrderInput {
  locale?: string
  guestName: string
  organizationName: string
  organizationLogoUrl: string | null
  orderNumber: number
  /** One line per item: "Handmade ceramic chess set (Ruby reds) × 1". */
  items: string[]
  heroImageUrl: string | null
  total: string
  /** The shipping address as one block, or null for pickup. */
  shipTo: string | null
  pickupAt: string | null
  shipBy: string | null
  manageUrl?: string | null
  contactPhone?: string | null
  contactEmail?: string | null
}

/** What the buyer paid, line by line, as Shopify's confirmation lists it: formatted amounts in the buyer's locale. */
export interface GuestOrderCharges {
  subtotal: string
  /** The rate's name and amount ("Thailand Post EMS · ฿500"); null for pickup. */
  shipping: string | null
  tax: string | null
  surcharge: string | null
  /** What a gift voucher paid, taken off the total. */
  voucher: string | null
  /** The card or method charged ("Visa - 4242"), as Stripe reports it. */
  paymentMethod: string | null
}

export function guestGiftVoucherMessage(input: {
  locale: string; organizationName: string; organizationLogoUrl: string | null; buyerName: string;
  giftMessage: string | null; voucherTitle: string; voucherValue: string; code: string; url: string
}): NotificationMessage {
  const t = (key: string, values?: Record<string, string>) => platformText(input.locale, `gift_vouchers.${key}`, values)
  const title = t('receive')
  const from = t('from', { name: input.buyerName })
  return {
    locale: input.locale, subject: title, title, preheader: from, intro: from, hero: null,
    organizationName: input.organizationName, organizationLogoUrl: input.organizationLogoUrl,
    sections: input.giftMessage ? [{ title: t('gift_message'), body: input.giftMessage }] : undefined,
    facts: [
      { key: 'voucher', label: input.voucherTitle, value: input.voucherValue },
      { key: 'code', label: t('code'), value: input.code },
    ],
    primaryAction: { url: input.url, label: t('view') },
    emailPurpose: 'transactional', emailReason: t('email_reason'), category: 'reservations_bookings',
  }
}

/** A paid order's receipt to its buyer, as Shopify's order confirmation. */
export function guestOrderConfirmedMessage(input: GuestOrderInput & { charges: GuestOrderCharges }): NotificationMessage {
  const locale = guestLocale(input)
  const labels = locale.messages
  return {
    locale: locale.locale,
    subject: guestSubject(labels['email.subject.order_confirmed']!.replace('{number}', String(input.orderNumber)), `${input.organizationName} - ${input.items.join(', ')}`, null,
      input.total, input.pickupAt ? `${labels['order.pickup_at']} ${input.pickupAt.split('\n')[0]}` : null, input.shipBy ? `${labels[input.pickupAt ? 'order.ready_by' : 'order.ships_by']} ${input.shipBy}` : null),
    title: labels['email.subject.order_confirmed']!.replace('{number}', String(input.orderNumber)),
    preheader: input.items.join(', '),
    hero: input.heroImageUrl ? { imageUrl: input.heroImageUrl, alt: input.items[0] ?? '' } : null,
    facts: facts(
      fact('items', labels['order.items']!, input.items.join('\n')),
      fact('subtotal', labels['shop.subtotal']!, input.charges.subtotal),
      fact('shipping', labels['shop.shipping']!, input.charges.shipping),
      fact('tax', labels['payment.tax']!, input.charges.tax),
      fact('surcharge', labels['payment.surcharge']!, input.charges.surcharge),
      fact('voucher', labels['gift_vouchers.paid_by_voucher']!, input.charges.voucher),
      fact('total', labels['payment.total']!, input.total),
      fact('paymentMethod', labels['order.payment_method']!, input.charges.paymentMethod),
      fact('shipTo', labels['order.ship_to']!, input.shipTo),
      fact('pickupAt', labels['order.pickup_at']!, input.pickupAt),
      // A collected order is ready by its date; a sent one ships by it.
      fact('shipBy', labels[input.pickupAt ? 'order.ready_by' : 'order.ships_by']!, input.shipBy),
    ),
    primaryAction: manageAction(input),
    sections: contactSection({ ...input, organizationLogoUrl: input.organizationLogoUrl, date: '', time: '', partySize: '' }),
    emailPurpose: 'transactional',
    emailReason: labels['email.reason.order']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

/**
 * The buyer's notice that their order is off, as Shopify's order cancelled:
 * either the payment never completed (nothing was charged), the business
 * refunded it in full before it shipped (the refund is its own email), or the
 * voucher that paid for it has its value back.
 */
export function guestOrderCancelledMessage(input: Omit<GuestOrderInput, 'shipBy' | 'shipTo' | 'pickupAt'> & { reason: 'unpaid' | 'refunded' | 'voucher'; voucherReturned: boolean }): NotificationMessage {
  const locale = guestLocale(input)
  const labels = locale.messages
  return {
    locale: locale.locale,
    subject: guestSubject(labels['email.subject.order_cancelled']!.replace('{number}', String(input.orderNumber)), `${input.organizationName} - ${input.items.join(', ')}`, null, input.total),
    title: labels['email.subject.order_cancelled']!.replace('{number}', String(input.orderNumber)),
    preheader: input.items.join(', '),
    hero: input.heroImageUrl ? { imageUrl: input.heroImageUrl, alt: input.items[0] ?? '' } : null,
    intro: [input.reason === 'voucher' ? null : labels[input.reason === 'unpaid' ? 'order.cancelled_unpaid' : 'order.cancelled_refunded'],
      input.voucherReturned ? labels['order.voucher_returned'] : null].filter(Boolean).join(' '),
    facts: facts(
      fact('items', labels['order.items']!, input.items.join('\n')),
      fact('total', labels[input.reason === 'unpaid' ? 'payment.total' : 'payment.paid']!, input.total),
    ),
    primaryAction: manageAction(input),
    sections: contactSection({ ...input, organizationLogoUrl: input.organizationLogoUrl, date: '', time: '', partySize: '' }),
    emailPurpose: 'transactional',
    emailReason: labels['email.reason.order']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}

/** The buyer's notice that their order left the business, with the carrier's tracking. */
export function guestOrderShippedMessage(input: Omit<GuestOrderInput, 'total' | 'shipBy'> & { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null }): NotificationMessage {
  const locale = guestLocale(input)
  const labels = locale.messages
  const collected = input.shipTo === null
  return {
    locale: locale.locale,
    subject: guestSubject(labels[collected ? 'email.subject.order_collected' : 'email.subject.order_shipped']!.replace('{number}', String(input.orderNumber)), `${input.organizationName} - ${input.items.join(', ')}`, null,
      [input.carrier, input.trackingNumber].filter(Boolean).join(' ') || null),
    title: labels[collected ? 'email.subject.order_collected' : 'email.subject.order_shipped']!.replace('{number}', String(input.orderNumber)),
    preheader: input.items.join(', '),
    hero: input.heroImageUrl ? { imageUrl: input.heroImageUrl, alt: input.items[0] ?? '' } : null,
    facts: facts(
      fact('items', labels['order.items']!, input.items.join('\n')),
      fact('carrier', labels['order.carrier']!, input.carrier),
      fact('trackingNumber', labels['order.tracking_number']!, input.trackingNumber),
      fact('shipTo', labels['order.ship_to']!, input.shipTo),
    ),
    primaryAction: input.trackingUrl ? { url: input.trackingUrl, label: labels['order.track']! } : manageAction(input),
    secondaryAction: input.trackingUrl ? manageAction(input) : undefined,
    sections: contactSection({ ...input, organizationLogoUrl: input.organizationLogoUrl, date: '', time: '', partySize: '' }),
    emailPurpose: 'transactional',
    emailReason: labels['email.reason.order']!.replace('{organization}', input.organizationName),
    category: 'reservations_bookings',
    organizationName: input.organizationName,
    organizationLogoUrl: input.organizationLogoUrl,
  }
}
