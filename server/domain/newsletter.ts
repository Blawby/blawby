import { HTTPError, type H3Event } from 'nitro'
import { z } from 'zod'
import { execute, executeBatch, queryFirst, type DbClient } from '~/server/db'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { attachNewsletterMeter, reportBillingUsage } from '~/server/utils/billing'
import { createAuth, type CloudflareEnv } from '~/server/utils/auth'
import { getResendClient, resendData, type ResendEnv } from '~/server/utils/resend'
import { getPlatformDomain } from '~/server/utils/dashboard-notification-links'
import { guestEmailRefusal, sendEmail } from '~/server/utils/email-delivery'
import { renderNotificationEmail } from '~/server/emails/render'
import { readNewsletterSettings, type NewsletterSettings } from '~/shared/newsletter'
import { getClientIp, hashClientIp, incrementHourlyRateLimit, HOUR_MS, DEFAULT_IP_HOURLY_LIMIT } from '~/server/utils/hourly-rate-limit'
import { isPlatformSite } from '~/utils/site-routing'
import { productNewsProvider, isProductNewsRecipient, type ProductNewsEnv } from '~/server/domain/product-news-contacts'
import { preparePublicTenantOrigin } from '~/server/utils/public-base'
import { setCategoryEmail } from '~/server/domain/notification-preferences'
import { documentOfRootSql } from '~/server/utils/content/documents'
import { publicTenantPageSql } from '~/server/utils/content/pages'
import { assertRoleAllows, roleAllows } from '~/server/utils/member-access'
import { isDemoOrganization } from '~/shared/demo'
import { hasPlatformEventPermission } from '~/server/utils/platform-admin-users'

export interface NewsletterOrganization {
  id: string
  name: string
  public_url: string | null
  newsletter_json: unknown
  plan: string
  theme_id: string
}

export function newsletterOrganizationQuery(organizationId: string | { sql: string }) {
  return { query: `SELECT id, name, theme_id, json_extract(settings_json, '$.newsletter') AS newsletter_json
    FROM organization WHERE id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}`,
  params: typeof organizationId === 'string' ? [organizationId] : [] }
}

export function prepareNewsletterOrganization(organizationId: string | { sql: string }) {
  const query = newsletterOrganizationQuery(organizationId)
  const plan = prepareOrganizationPlan(organizationId)
  const origin = preparePublicTenantOrigin(organizationId)
  return {
    queries: [query, plan.query, ...origin.queries],
    read([organizationRows, planRows, ...originRows]: D1Result[], env: Pick<CloudflareEnv, 'NUXT_PUBLIC_PLATFORM_DOMAIN' | 'NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN'>): NewsletterOrganization {
      const organization = organizationRows!.results[0] as Omit<NewsletterOrganization, 'plan' | 'public_url'> | undefined
      if (!organization) throw new HTTPError({ statusCode: 404, message: 'Business not found', data: { code: 'ORGANIZATION_NOT_FOUND' } })
      return { ...organization, plan: plan.read(planRows!, organization.id), public_url: origin.read(originRows, env) }
    },
  }
}

export async function readNewsletterOrganization(db: DbClient, organizationId: string, env: Pick<CloudflareEnv, 'NUXT_PUBLIC_PLATFORM_DOMAIN' | 'NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN'>): Promise<NewsletterOrganization> {
  const plan = prepareNewsletterOrganization(organizationId)
  return plan.read(await executeBatch(db, plan.queries), env)
}

export function prepareNewsletterDashboard(organizationId: string | { sql: string }, env: CloudflareEnv, event: H3Event) {
  const plan = prepareNewsletterOrganization(organizationId)
  return { queries: plan.queries, async read(rows: D1Result[], organization: { id: string; role: string; subdomain?: string | null }) {
    await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['read'] } })
    const saved = plan.read(rows, env)
    const canConfigure = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { settings: ['update'], billing: ['update'] } })
      && (!isDemoOrganization(organization) || await hasPlatformEventPermission(event, env, { platform: ['access'] }))
    return { plan: saved.plan, can_configure: canConfigure, ...await readNewsletterScreen(env, saved) }
  } }
}

export function requireNewsletterAccess(organization: NewsletterOrganization, env: ProductNewsEnv) {
  // Blawby's existing Product News audience is a configured platform capability,
  // separate from the customer service sold on Business. Its IDs stay in that configuration.
  if (isPlatformSite({ themeId: organization.theme_id })) { productNewsProvider(env); return }
  if (organization.plan !== 'business') throw new HTTPError({ statusCode: 403, message: 'Newsletters require the Business plan', data: { code: 'ENTITLEMENT_REQUIRED', feature: 'newsletter' } })
}

function resolvedNewsletterSettings(env: ProductNewsEnv, organization: Pick<NewsletterOrganization, 'theme_id' | 'newsletter_json'>) {
  const settings = readNewsletterSettings(organization.newsletter_json)
  if (!settings || !isPlatformSite({ themeId: organization.theme_id })) return settings
  const provider = productNewsProvider(env)
  return { ...settings, segment_id: provider.segmentId, topic_id: provider.topicId }
}

export function requireNewsletter(organization: NewsletterOrganization, env: ProductNewsEnv): NewsletterSettings & { segment_id: string; topic_id: string } {
  requireNewsletterAccess(organization, env)
  const settings = resolvedNewsletterSettings(env, organization)
  if (!settings?.segment_id || !settings.topic_id) throw new HTTPError({ statusCode: 409, message: 'Finish setting up the newsletter sending domain first', data: { code: 'NEWSLETTER_SETUP_REQUIRED' } })
  return { ...settings, segment_id: settings.segment_id, topic_id: settings.topic_id }
}

export async function newsletterDomain(env: ResendEnv, settings: NewsletterSettings, requireVerified = false) {
  const domain = await resendData('domains.get', () => getResendClient(env).domains.get(settings.domain_id))
  if (settings.from_email.split('@')[1] !== domain.name) throw new HTTPError({ statusCode: 409, message: 'The newsletter sender does not match its sending domain', data: { code: 'NEWSLETTER_DOMAIN_MISMATCH' } })
  if (requireVerified && (domain.status !== 'verified' || domain.capabilities.sending !== 'enabled')) {
    throw new HTTPError({ statusCode: 409, message: 'Verify your newsletter sending domain before collecting contacts or sending articles', data: { code: 'NEWSLETTER_DOMAIN_NOT_VERIFIED' } })
  }
  return domain
}

/** Resend bills retained contacts, including opt-outs. One paginated segment read, no per-contact calls. */
export async function newsletterContactCount(env: ResendEnv, settings: Pick<NewsletterSettings, 'segment_id'>): Promise<number | null> {
  // No audience has been created while the sending domain awaits verification.
  if (!settings.segment_id) return null
  const resend = getResendClient(env)
  let count = 0
  let after: string | undefined
  for (;;) {
    const page = await resendData('contacts.list', () => resend.contacts.list({ segmentId: settings.segment_id!, limit: 100, ...(after ? { after } : {}) }))
    count += page.data.length
    if (!page.has_more) return count
    const last = page.data.at(-1)
    if (!last) throw new Error('Resend returned an empty contacts page with has_more=true')
    after = last.id
  }
}

export async function readNewsletterScreen(env: CloudflareEnv, organization: NewsletterOrganization) {
  const settings = resolvedNewsletterSettings(env, organization)
  const platform = isPlatformSite({ themeId: organization.theme_id })
  if (!settings) return { settings: null, domain: null, contacts: await newsletterIndexCount(env, organization), enabled: platform || organization.plan === 'business', platform }
  const [domain, contacts] = await Promise.all([newsletterDomain(env, settings), newsletterContactCount(env, settings)])
  return { settings, domain, contacts, enabled: platform || organization.plan === 'business', platform }
}

export async function newsletterIndexCount(env: ProductNewsEnv, organization: Pick<NewsletterOrganization, 'theme_id' | 'newsletter_json'>) {
  const settings = resolvedNewsletterSettings(env, organization)
  if (settings) return newsletterContactCount(env, settings)
  if (isPlatformSite({ themeId: organization.theme_id })) {
    if (!env.RESEND_PRODUCT_NEWS_SEGMENT_ID && !env.RESEND_PRODUCT_NEWS_TOPIC_ID) return null
    return newsletterContactCount(env, { segment_id: productNewsProvider(env).segmentId })
  }
  return null
}

/** The domain, audience and consent topic are provider resources; only their explicit selection is saved here. */
export async function configureNewsletter(env: CloudflareEnv, db: DbClient, organization: NewsletterOrganization, input: { from_email: string; revision: string | null }) {
  requireNewsletterAccess(organization, env)
  const fromEmail = z.string().email().parse(input.from_email.trim().toLowerCase())
  const existing = readNewsletterSettings(organization.newsletter_json)
  if ((existing?.revision ?? null) !== input.revision) throw new HTTPError({ statusCode: 409, message: 'Newsletter settings changed. Reload before saving.', data: { code: 'NEWSLETTER_CHANGED' } })
  const platform = isPlatformSite({ themeId: organization.theme_id })
  if (!platform) await attachNewsletterMeter(env, organization.id)
  const resend = getResendClient(env)
  const name = fromEmail.split('@')[1]!
  let domainId: string
  if (existing && existing.from_email.split('@')[1] === name) domainId = (await newsletterDomain(env, { ...existing, from_email: fromEmail })).id
  else {
    // Reuse a configured account domain only when this business's own domain
    // records establish ownership of the exact requested sending name.
    const owned = await queryFirst<{ id: string }>(db, `SELECT id FROM organization_domains WHERE organization_id = ? AND status = 'active' AND (domain = ? OR ? LIKE '%.' || domain)`, [organization.id, name, name])
    let selected: string | null = null
    if (owned) {
      let after: string | undefined
      for (;;) {
        const page = await resendData('domains.list', () => resend.domains.list({ limit: 100, ...(after ? { after } : {}) }))
        for (const domain of page.data) {
          if (domain.name !== name) continue
          if (selected) throw new Error('Resend has duplicate entries for the requested sending domain')
          selected = domain.id
        }
        if (!page.has_more) break
        const last = page.data.at(-1)
        if (!last) throw new Error('Resend returned an empty domains page with has_more=true')
        after = last.id
      }
    }
    domainId = selected ?? (await resendData('domains.create', () => resend.domains.create({ name }))).id
  }
  const settings: NewsletterSettings = { domain_id: domainId, segment_id: platform ? null : existing?.segment_id ?? null, topic_id: platform ? null : existing?.topic_id ?? null, from_email: fromEmail, revision: crypto.randomUUID() }
  await saveNewsletterSelection(db, organization.id, settings, input.revision)
  if (!platform) await reportBillingUsage(env, db, organization.id, { committed: true })
  return settings
}

async function saveNewsletterSelection(db: DbClient, organizationId: string, settings: NewsletterSettings, previousRevision: string | null) {
  const written = await execute(db, `UPDATE organization SET settings_json = json_set(settings_json, '$.newsletter', json(?)), updated_at = ?
    WHERE id = ? AND json_extract(settings_json, '$.newsletter.revision') IS ?`, [JSON.stringify(settings), new Date().toISOString(), organizationId, previousRevision])
  if (written.meta.changes !== 1) throw new HTTPError({ statusCode: 409, message: 'Newsletter settings changed before saving. Reload before continuing.', data: { code: 'NEWSLETTER_CHANGED' } })
}

/** After DNS verification, create and retain each explicit provider selection before the next operation. */
export async function activateNewsletter(env: CloudflareEnv, db: DbClient, organization: NewsletterOrganization, settings: NewsletterSettings) {
  requireNewsletterAccess(organization, env)
  settings = resolvedNewsletterSettings(env, { ...organization, newsletter_json: settings })!
  await newsletterDomain(env, settings, true)
  const resend = getResendClient(env)
  if (!settings.segment_id) {
    const segment = await resendData('segments.create', () => resend.segments.create({ name: `${organization.name} newsletter` }))
    const next = { ...settings, segment_id: segment.id, revision: crypto.randomUUID() }
    await saveNewsletterSelection(db, organization.id, next, settings.revision)
    settings = next
  }
  if (!settings.topic_id) {
    // Current official OpenAPI documents visibility; SDK 6.32.1 forwards it but omits its type.
    // https://github.com/resend/resend-openapi/blob/main/resend.yaml (CreateTopicOptions)
    const topic = { name: organization.name.slice(0, 50), description: `Email newsletter from ${organization.name}`.slice(0, 200), defaultSubscription: 'opt_out' as const, visibility: 'private' as const }
    const created = await resendData('topics.create', () => resend.topics.create(topic))
    const next = { ...settings, topic_id: created.id, revision: crypto.randomUUID() }
    await saveNewsletterSelection(db, organization.id, next, settings.revision)
    settings = next
  }
  return settings
}

/** Confirmation uses Better Auth's expiring, single-use verification store, without creating an identity. */
export async function requestNewsletterSubscription(event: H3Event, env: CloudflareEnv, organization: NewsletterOrganization, input: { email: unknown; consent: unknown; block_id: unknown }) {
  const email = z.string().email().parse(input.email).trim().toLowerCase()
  if (guestEmailRefusal(env, email)) throw new HTTPError({ statusCode: 422, message: 'Enter an email address that can receive mail', data: { code: 'INVALID_EMAIL' } })
  if (input.consent !== true) throw new HTTPError({ statusCode: 422, message: 'Agree to receive this business’s newsletter first', data: { code: 'NEWSLETTER_CONSENT_REQUIRED' } })
  const blockId = z.string().min(1).parse(input.block_id)
  const block = await queryFirst<{ consent: string }>(env.DB, `SELECT b.data_json ->> '$.consent' AS consent FROM content_blocks b
    JOIN content_documents d ON d.id = b.document_id
    JOIN content_documents root ON ${documentOfRootSql('d', 'root')} AND root.row_role = 'root' AND root.organization_id = d.organization_id AND root.kind = d.kind
    JOIN organization_locales language ON language.organization_id = root.organization_id AND language.locale = d.locale AND language.status = 'published'
    WHERE b.id = ? AND b.type = 'subscribe' AND root.organization_id = ?
    AND ((root.kind = 'article' AND root.status = 'published') OR (root.kind = 'page' AND ${publicTenantPageSql('root')}))`, [blockId, organization.id])
  if (!block?.consent?.trim()) throw new HTTPError({ statusCode: 404, message: 'This newsletter signup is unavailable', data: { code: 'NEWSLETTER_BLOCK_NOT_FOUND' } })
  const settings = requireNewsletter(organization, env)
  await newsletterDomain(env, settings, true)
  if (!organization.public_url) throw new HTTPError({ statusCode: 409, message: 'The business needs a published website address', data: { code: 'PUBLIC_URL_REQUIRED' } })
  const ip = await hashClientIp(getClientIp(event))
  if (!(await incrementHourlyRateLimit(env.DB, `newsletter:${organization.id}:${ip}`, DEFAULT_IP_HOURLY_LIMIT, HOUR_MS))) {
    throw new HTTPError({ statusCode: 429, message: 'Too many confirmation requests. Try again later.', data: { code: 'RATE_LIMITED' } })
  }
  const token = crypto.randomUUID()
  const { internalAdapter } = await createAuth(env).$context
  await internalAdapter.createVerificationValue({ identifier: `newsletter:${organization.id}:${token}`, value: JSON.stringify({ organization_id: organization.id, email, consent: block.consent }), expiresAt: new Date(Date.now() + 24 * HOUR_MS) })
  const url = new URL('/newsletter/confirm', organization.public_url)
  url.searchParams.set('token', token)
  const message = await renderNotificationEmail({
    emailPurpose: 'transactional', category: 'product_news', emailReason: `You asked to receive ${organization.name}’s newsletter.`,
    organizationName: organization.name, title: 'Confirm your subscription', preheader: `Receive ${organization.name}’s newsletter`, hero: null, facts: [],
    intro: `Confirm that you want to receive ${organization.name}’s newsletter.`, primaryAction: { label: 'Confirm subscription', url: url.toString() }, finePrint: 'This link expires in 24 hours. If you did not request this newsletter, ignore this email.',
  }, { platformDomain: getPlatformDomain(env) })
  const delivery = await sendEmail({ ...env, EMAIL_FROM: `${organization.name.replace(/[<>\r\n]/g, '')} <${settings.from_email}>` }, { to: email, subject: `Confirm your subscription to ${organization.name}`, html: message.html, text: message.text, emailPurpose: 'transactional', idempotencyKey: `newsletter-confirm:${token}` })
  if (delivery.status === 'failed') throw new HTTPError({ statusCode: 502, message: delivery.error, data: { code: delivery.code } })
  return { confirmation_required: true }
}

export async function confirmNewsletterSubscription(env: CloudflareEnv, organization: NewsletterOrganization, token: string) {
  const settings = requireNewsletter(organization, env)
  await newsletterDomain(env, settings, true)
  const { internalAdapter, adapter } = await createAuth(env).$context
  const verification = await internalAdapter.consumeVerificationValue(`newsletter:${organization.id}:${z.string().uuid().parse(token)}`)
  if (!verification) throw new HTTPError({ statusCode: 410, message: 'This confirmation link expired or was already used. Subscribe again to request a new one.', data: { code: 'NEWSLETTER_CONFIRMATION_EXPIRED' } })
  const confirmed = z.object({ organization_id: z.string(), email: z.string().email(), consent: z.string().min(1) }).parse(JSON.parse(verification.value))
  if (confirmed.organization_id !== organization.id) throw new HTTPError({ statusCode: 403, message: 'This confirmation belongs to a different business', data: { code: 'NEWSLETTER_TENANT_MISMATCH' } })
  const platform = isPlatformSite({ themeId: organization.theme_id })
  const user = platform ? await adapter.findOne<{ id: string; email: string; emailVerified: boolean; isAnonymous: boolean; banned: boolean | null }>({
    model: 'user', where: [{ field: 'email', value: confirmed.email }], select: ['id', 'email', 'emailVerified', 'isAnonymous', 'banned'],
  }) : null
  if (user && !isProductNewsRecipient(user)) throw new HTTPError({ statusCode: 403, message: 'This account is not eligible for Product News', data: { code: 'PRODUCT_NEWS_ACCOUNT_INELIGIBLE' } })
  const resend = getResendClient(env)
  const contact = await resendData('contacts.get', () => resend.contacts.get({ email: confirmed.email }), { notFound: 'null' })
  let added = !contact
  if (contact) {
    let after: string | undefined
    for (;;) {
      const page = await resendData('contacts.segments.list', () => resend.contacts.segments.list({ contactId: contact.id, limit: 100, ...(after ? { after } : {}) }))
      if (page.data.some(segment => segment.id === settings.segment_id)) break
      if (!page.has_more) { added = true; break }
      const last = page.data.at(-1)
      if (!last) throw new Error('Resend returned an empty contact segments page with has_more=true')
      after = last.id
    }
  }
  // Never clear the global opt-out or modify another business’s topic.
  if (!contact) await resendData('contacts.create', () => resend.contacts.create({ email: confirmed.email, segments: [{ id: settings.segment_id }], topics: [{ id: settings.topic_id, subscription: 'opt_in' }] }))
  else {
    if (added) await resendData('contacts.segments.add', () => resend.contacts.segments.add({ email: confirmed.email, segmentId: settings.segment_id }))
    await resendData('contacts.topics.update', () => resend.contacts.topics.update({ email: confirmed.email, topics: [{ id: settings.topic_id, subscription: 'opt_in' }] }))
  }
  if (user) await setCategoryEmail(env.DB, user.id, 'product_news', contact?.unsubscribed !== true, { origin: 'provider' })
  if (!platform && added) await reportBillingUsage(env, env.DB, organization.id, { committed: true })
  return { confirmed: true, globally_unsubscribed: contact?.unsubscribed === true }
}
