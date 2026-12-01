#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { spawnYarn } from './utils/spawn-yarn.mjs'
import { getResendClient, resendData } from '../server/utils/resend.ts'

const { values: options } = parseArgs({ options: {
  'newsletter-preflight': { type: 'boolean' },
  'base-url': { type: 'string' },
  'organization-a': { type: 'string' },
  'organization-b': { type: 'string' },
  'article-a': { type: 'string' },
  'article-b': { type: 'string' },
  'timing-segment': { type: 'string' },
} })

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required env var: ${name}`)
  return value
}

const quote = value => `'${value.replace(/'/g, "''")}'`
const recipientHash = value => createHash('sha256').update(value.toLowerCase().trim()).digest('hex')

function read(sql, local = false) {
  const result = spawnYarn(['wrangler', 'd1', 'execute', 'DB', ...(local ? ['--local', '--env', 'e2e'] : ['--remote']), '--json', '--command', sql], {
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Production canary database read failed', { cause: result.stderr || result.stdout })
  const [response] = JSON.parse(result.stdout)
  if (!response?.success || !Array.isArray(response.results)) throw new Error('Unexpected production canary database response')
  return response.results
}

/** A read-only plan for the newsletter real-send canary, using only existing local fixtures. */
async function newsletterPreflight() {
  const recipient = required('CANARY_LOGIN_EMAIL').toLowerCase()
  if (recipient !== 'paulchrisluke+app-review@gmail.com') throw new Error('The newsletter canary recipient must be the existing review login')
  const base = new URL(options['base-url'] ?? 'http://localhost:3000')
  if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Newsletter canaries use a local disposable Worker and D1')
  const targets = ['a', 'b'].map(key => {
    const organization_id = options[`organization-${key}`]
    const article_id = options[`article-${key}`]
    if (!organization_id || !article_id) throw new Error(`Provide explicit --organization-${key} and --article-${key} from the existing local fixture`)
    return { organization_id, article_id, sending_domain: `canary-news-${key}.blawby.com`, from_email: `newsletter@canary-news-${key}.blawby.com` }
  })
  if (targets[0].organization_id === targets[1].organization_id || targets[0].article_id === targets[1].article_id) throw new Error('The newsletter canary needs two distinct local businesses and articles')
  const resend = getResendClient(process.env)
  const usage = await resendData('usage.get', () => resend.usage.get())
  const segments = await resendData('segments.list', () => resend.segments.list({ limit: 100 }))
  const contact = await resendData('contacts.get', () => resend.contacts.get({ email: recipient }), { notFound: 'null' })
  const suppression = await resendData('suppressions.get', () => resend.suppressions.get(recipient), { notFound: 'null' })
  const domains = []
  let after
  for (;;) {
    const page = await resendData('domains.list', () => resend.domains.list({ limit: 100, ...(after ? { after } : {}) }))
    domains.push(...page.data)
    if (!page.has_more) break
    if (!page.data.at(-1)) throw new Error('Resend returned an empty domains page with has_more=true')
    after = page.data.at(-1).id
  }
  let paginationSample = null
  if (options['timing-segment']) {
    const segment = await resendData('segments.get', () => resend.segments.get(options['timing-segment']))
    let cursor
    let requests = 0
    let contacts = 0
    const started = performance.now()
    for (;;) {
      const page = await resendData('contacts.list', () => resend.contacts.list({ segmentId: segment.id, limit: 1, ...(cursor ? { after: cursor } : {}) }))
      requests += 1
      contacts += page.data.length
      if (!page.has_more || requests === 10) break
      if (!page.data.at(-1)) throw new Error('Resend returned an empty timing page with has_more=true')
      cursor = page.data.at(-1).id
    }
    paginationSample = { segment_id: segment.id, page_size: 1, requests, contacts_read: contacts, elapsed_ms: Math.round(performance.now() - started) }
  }
  let fixture
  try {
    if (!existsSync('.wrangler/state/v3/d1')) throw new Error('Local D1 has not been set up and seeded in this checkout')
    fixture = { status: 'read', rows: read(`SELECT o.id AS organization_id, o.name, o.slug, o.status, o.onboarding_status,
      d.id AS article_id, d.title, d.status AS article_status, d.visibility,
      json_extract(o.settings_json, '$.newsletter') AS newsletter_json,
      (SELECT json_group_array(json_object('plan', s.plan, 'status', s.status, 'period_end', s.periodEnd)) FROM subscription s WHERE s.referenceId = o.id) AS subscriptions,
      (SELECT count(*) FROM content_blocks b WHERE b.document_id = d.id AND b.type = 'subscribe') AS signup_blocks,
      EXISTS (SELECT 1 FROM broadcasts b WHERE b.content_document_id = d.id) AS already_broadcast
      FROM organization o JOIN content_documents d ON d.organization_id = o.id AND d.row_role = 'root' AND d.kind = 'article'
      WHERE ${targets.map(target => `(o.id = ${quote(target.organization_id)} AND d.id = ${quote(target.article_id)})`).join(' OR ')}`, true) }
  } catch (error) {
    fixture = { status: 'failed', reason: error instanceof Error ? error.message : String(error) }
  }
  const senderDomains = []
  for (const target of targets) {
    const found = domains.filter(domain => domain.name === target.sending_domain)
    if (found.length > 1) throw new Error(`Resend has duplicate domains named ${target.sending_domain}`)
    senderDomains.push({ ...target, domain: found.length ? await resendData('domains.get', () => resend.domains.get(found[0].id)) : null })
  }
  const blockers = []
  if (fixture.status !== 'read' || fixture.rows.length !== 2) blockers.push('The two explicit local published article fixtures must exist')
  if (fixture.status === 'read' && fixture.rows.some(row => row.status !== 'active' || row.onboarding_status !== 'active' || row.article_status !== 'published' || row.visibility !== 'listed' || row.already_broadcast)) blockers.push('Each fixture needs a live site and an unsent published, listed article')
  if (fixture.status === 'read' && fixture.rows.some(row => !JSON.parse(row.subscriptions).some(subscription => subscription.plan === 'business' && ['active', 'trialing'].includes(subscription.status) && (subscription.period_end === null || subscription.period_end > Date.now() / 1000)))) blockers.push('Each local fixture must have an active Business plan through Better Auth before newsletter setup')
  if (contact?.unsubscribed) blockers.push('The named recipient has a global marketing opt-out; this canary will not clear it')
  if (suppression) blockers.push('The named recipient is on the provider suppression list')
  if (usage.segments.limit !== null && usage.segments.used + 2 > usage.segments.limit) blockers.push('The provider plan has insufficient space for two dedicated newsletter segments')
  if (usage.contacts.used + (contact ? 0 : 1) > usage.contacts.limit) blockers.push('The provider contact allowance is full')
  if (usage.domains.limit !== null && usage.domains.used + senderDomains.filter(target => target.domain === null).length > usage.domains.limit) blockers.push('The provider plan has insufficient space for the two dedicated sending domains')
  console.log(JSON.stringify({
    status: blockers.length ? 'blocked' : 'ready_for_review', mode: 'newsletter_preflight', writes: 0, emails: 0,
    maximum_canary_emails: 4, recipient, local_base_url: base.origin, fixture, sender_domains: senderDomains,
    provider_usage: usage,
    existing_segments: segments,
    provider_pagination_sample: paginationSample,
    existing_verified_sending_domains: domains.filter(domain => domain.status === 'verified' && domain.capabilities.sending === 'enabled').map(domain => ({ id: domain.id, name: domain.name })),
    existing_recipient: contact ? { id: contact.id, unsubscribed: contact.unsubscribed } : null,
    required_operations: ['Configure each dedicated sender through the local newsletter operation', 'Publish only the DNS records Resend returns for those new domains', 'Verify both domains and finish audience setup through the local newsletter operation', 'Insert each signup block through the existing article editor', 'Send two confirmation emails to the named canary and confirm them', 'Send article A once; concurrent and repeated sends must add no deliveries', 'Unsubscribe A through its provider link, then send article B once', 'Read back both audiences, topic preferences and broadcast recipients; preserve unrelated contact state'],
    blockers,
  }, null, 2))
  if (blockers.length) process.exitCode = 1
}

async function request(url, expectedStatus, options) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000), ...options })
  const body = await response.json()
  if (response.status !== expectedStatus) {
    throw new Error(`${url.pathname}: expected ${expectedStatus}, received ${response.status}: ${body.code ?? body.error ?? 'unknown error'}`)
  }
  return body
}

async function main() {
  const organization = required('CANARY_ORG_ID')
  const email = required('CANARY_NOTIFICATION_EMAIL')
  const phone = required('CANARY_NOTIFICATION_PHONE_E164')
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('The canary phone must be in E.164 format')

  // Resolve the public origin from the explicitly configured canary organization.
  // The platform/auth base URL is not necessarily the tenant that accepts bookings.
  const [target] = read(`
    SELECT d.domain,
      EXISTS (SELECT 1 FROM member m JOIN user u ON u.id = m.userId
        WHERE m.organizationId = o.id AND m.role IN ('owner','admin')
          AND u.phoneNumberVerified = 1 AND u.phoneNumber = ${quote(phone)}) AS verified_phone
    FROM organization o JOIN organization_domains d
      ON d.organization_id = o.id AND d.role = 'canonical' AND d.status = 'active'
    WHERE o.id = ${quote(organization)} AND o.status = 'active'
  `)
  if (!target?.domain || !target.verified_phone) throw new Error('The canary workspace or its verified WhatsApp recipient could not be resolved')
  const origin = new URL(`https://${target.domain}`)
  // The canary books a table: a booking of the location's table product, which a party of two books without paying.
  const tables = read(`
    SELECT p.slug, pl.location_id FROM products p
      JOIN product_booking_configs c ON c.product_id = p.id AND c.organization_id = p.organization_id
      JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id AND pub.published = 1
      JOIN product_locations pl ON pl.product_id = p.id AND pl.organization_id = p.organization_id AND pl.active = 1 AND pl.published = 1
     WHERE p.organization_id = ${quote(organization)} AND p.kind = 'table' AND p.active = 1
       AND (c.online_payment_required = 0 OR c.payment_min_party_size > 2) ORDER BY p.slug, pl.location_id
  `)
  let available
  for (const { slug, location_id } of tables) {
    const url = new URL(`/api/public/products/${encodeURIComponent(slug)}/availability`, origin)
    url.search = new URLSearchParams({ location_id }).toString()
    const { sessions } = await request(url, 200)
    const session = sessions.find(session => !session.is_full && (session.remaining === null || session.remaining >= 2)
      && Date.parse(session.starts_at) > Date.now() + 7 * 86_400_000)
    if (session) { available = { slug, product_session_id: session.id }; break }
  }
  if (!available) throw new Error('The canary workspace has no table a party of two can book without paying')

  const post = (path, body, status) => request(new URL(path, origin), status, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const key = randomUUID()
  const name = `Notification canary ${key.slice(0, 8)}`
  const contact = await post('/api/public/contact', { name, email, message: 'Dedicated notification delivery check.' }, 201)
  const reservation = await post(`/api/public/products/${encodeURIComponent(available.slug)}/book`, {
    product_session_id: available.product_session_id, party_size: 2, guest_name: name, guest_email: email, guest_phone: phone, idempotency_key: key,
  }, 201)
  if (!reservation.conversation_id || !reservation.cancellation_token) throw new Error('The canary table booking did not return its cancellation capability')
  const cancelled = await request(new URL(`/api/public/booking-requests/${encodeURIComponent(reservation.conversation_id)}/cancel`, origin), 200, {
    method: 'POST', headers: { authorization: `Bearer ${reservation.cancellation_token}` },
  })
  if (cancelled.success !== true || cancelled.kind !== 'booking') throw new Error('The canary table booking did not confirm cancellation')
  if (!contact.conversation_id) throw new Error('The canary contact did not return its conversation ID')

  const requiredReceipts = [
    ['contact_email', contact.conversation_id, 'email', 'resend', 'guest_acknowledgement', 'contact_customer_received', email],
    ['reservation_email', reservation.conversation_id, 'email', 'resend', 'guest_acknowledgement', 'booking_customer_received', email],
    ['reservation_whatsapp', reservation.conversation_id, 'whatsapp', 'meta', 'owner_alert', 'new_reservation', phone],
    ['cancellation_email', reservation.conversation_id, 'email', 'resend', 'status_update', 'booking_customer_cancelled', email],
    ['cancellation_whatsapp', reservation.conversation_id, 'whatsapp', 'meta', 'owner_alert', 'reservation_cancelled', phone],
  ]
  const deadline = Date.now() + 45_000
  let missing
  do {
    const rows = read(`
      SELECT d.id, m.conversation_id, d.channel, d.provider, d.purpose, d.status, d.provider_message_id
      FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id
      WHERE m.organization_id = ${quote(organization)} AND m.conversation_id IN (${quote(contact.conversation_id)}, ${quote(reservation.conversation_id)})
    `)
    const evidence = Object.fromEntries(requiredReceipts.map(([label, conversationId, channel, provider, purpose, template, recipient]) => {
      const suffix = `:${purpose}:${channel}:${template}:${recipientHash(recipient)}`
      return [label, rows.find(row => row.conversation_id === conversationId && row.provider === provider
        && ['accepted', 'sent', 'delivered', 'read'].includes(row.status)
        && row.provider_message_id && row.id.endsWith(suffix))?.provider_message_id]
    }))
    missing = Object.keys(evidence).filter(label => !evidence[label])
    if (!missing.length) {
      console.log(JSON.stringify({ status: 'pass', contact_id: contact.conversation_id, reservation_id: reservation.conversation_id, provider_message_ids: evidence }, null, 2))
      return
    }
    await new Promise(resolve => setTimeout(resolve, 1500))
  } while (Date.now() < deadline)
  throw new Error(`No provider acceptance receipt for: ${missing.join(', ')}`)
}

(options['newsletter-preflight'] ? newsletterPreflight() : main()).catch(error => {
  console.error(error)
  process.exitCode = 1
})
