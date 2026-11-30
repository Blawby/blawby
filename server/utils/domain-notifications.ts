import { domainUpdateMessage } from '~/server/notifications/events'
import { queryAll, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { notifyOwner } from '~/server/utils/notifications'
import { buildDashboardUrl } from '~/server/utils/dashboard-links'
import { domainInstructions, groupedStatus } from '~/server/utils/domain-read-model'
import { rootDomainForPair } from '~/server/utils/domain-shared'
import { ZARAZ_SYNC_STATUS, type DomainRecord } from '~/server/utils/domains'

interface DomainNotificationEnv extends CloudflareEnv {
  PLATFORM_OWNER_EMAILS?: string
}

/** What an alert told the owner about a site's hostnames, kept on its audit row. */
interface DomainTold {
  hostnames: string[]
  status: string
  /** Each error and DNS record the message asked the owner to act on. */
  needs: string[]
}

/** Connecting a domain again this soon after its removal was told repeats nothing the owner already has. */
const RECONNECT_WINDOW_MS = 60 * 60 * 1000

/** The Blawby operator addresses operational mail is copied to. */
export function platformOperatorEmails(env: { PLATFORM_OWNER_EMAILS?: string }): string[] {
  return String(env.PLATFORM_OWNER_EMAILS || '')
    .split(',')
    .map(email => email.trim())
    .filter(Boolean)
}

function describe(domains: DomainRecord[]) {
  const waiting = domains.filter(domain => domain.status !== 'active')
  const failures = domains.flatMap((domain) => {
    const error = domain.error_message?.trim()
    return error && !error.startsWith(ZARAZ_SYNC_STATUS) ? [{ hostname: domain.domain, error }] : []
  })
  const instructions = waiting.map(domainInstructions)
  const records = instructions.flatMap(item => item.records)
  const status = groupedStatus(domains)
  return {
    errors: failures.map(failure => domains.length > 1 ? `${failure.hostname}: ${failure.error}` : failure.error),
    records,
    apexNote: instructions.find(item => item.apex_note)?.apex_note ?? null,
    told: {
      hostnames: domains.map(domain => domain.domain),
      status,
      // While a domain is pending or verifying, Cloudflare's note that it is not pointed yet
      // repeats the records already asked for; a reason is something to act on once setup has failed.
      needs: [
        ...(status === 'failed' || status === 'blocked' ? failures.map(failure => `${failure.hostname}: ${failure.error}`) : []),
        ...records.map(record => `${record.type} ${record.name} ${record.value}`),
      ],
    } satisfies DomainTold,
  }
}

/**
 * Tells the owner where a site's custom domain stands, as one alert for the
 * hostname and its www twin: every member who wants organization-and-billing
 * messages hears on each channel they chose. It sends only news: a status the
 * owner was not last told, or an error or DNS record they have not been asked
 * to act on. Verification starting is not news by itself. Operators are copied
 * when the domain goes live or cannot be set up.
 */
export async function notifyDomainLifecycle(
  env: DomainNotificationEnv,
  db: DbClient,
  opts: {
    organizationId: string
    /** Either hostname of the pair. */
    domain: string
    added?: boolean
    /** The pair as it stood before the check that led here: what the owner knows when no alert has told them anything. */
    before?: DomainRecord[]
  },
) {
  const root = rootDomainForPair(opts.domain)
  const rows = await queryAll<Partial<DomainRecord> & { organization_slug: string }>(db, `
    SELECT d.*, o.slug AS organization_slug FROM organization o
    LEFT JOIN organization_domains d ON d.organization_id = o.id AND d.domain IN (?, ?)
      AND d.type = 'custom' AND d.desired_state = 'active' AND d.status <> 'disabled'
    WHERE o.id = ? ORDER BY length(d.domain)
  `, [root, `www.${root}`, opts.organizationId])
  const organizationSlug = rows[0]?.organization_slug
  if (!organizationSlug) throw new Error(`Organization ${opts.organizationId} not found`)
  const domains = rows.filter((row): row is DomainRecord & { organization_slug: string } => Boolean(row.id))

  const alertKey = `domain:${opts.organizationId}:${root}:`
  const alerts = (await queryAll<{ id: string; created_at: string; told: string | null }>(db, `
    SELECT id, created_at, json_extract(payload_json, '$.metadata.told') AS told FROM activity_entries a
    WHERE organization_id = ? AND event_name = 'owner.alerted' AND dedupe_key >= ? AND dedupe_key < ?
      -- An alert whose sends never started told nobody: the next check finds its row again and sends.
      AND EXISTS (SELECT 1 FROM guest_thread_deliveries WHERE activity_entry_id = a.id)
    ORDER BY created_at DESC, rowid DESC LIMIT 2
  `, [opts.organizationId, `alert:${alertKey}`, `alert:${alertKey.slice(0, -1)};`]))
    .map(alert => ({ ...alert, told: JSON.parse(alert.told ?? 'null') as DomainTold | null }))
  const [latest, earlier] = alerts
  // After a removal, the domain being back with no alert since means its reconnection repeated what was told before.
  const reconnected = domains.length && latest?.told?.status === 'deleted' && earlier?.told
    && (!opts.added || Date.now() - Date.parse(latest.created_at) < RECONNECT_WINDOW_MS)
  const lastTold = (reconnected ? earlier.told : latest?.told) ?? (opts.before?.length ? describe(opts.before).told : null)

  const current = domains.length
    ? describe(domains)
    : { errors: [], records: [], apexNote: null, told: { hostnames: latest?.told?.hostnames ?? [opts.domain], status: 'deleted', needs: [] } satisfies DomainTold }
  const { told } = current
  const news = !lastTold
    || told.needs.some(need => !lastTold.needs.includes(need))
    || (told.status !== lastTold.status && (told.status !== 'verifying' || opts.added))
  if (!news) return

  const dashboardUrl = buildDashboardUrl({ env, organizationId: opts.organizationId, organizationSlug }, 'organization.domains')
  const message = domainUpdateMessage({
    added: opts.added, domain: told.hostnames.length > 1 ? root : told.hostnames[0]!, hostnames: told.hostnames, status: told.status,
    error: current.errors.join('; ') || null, records: current.records, apexNote: current.apexNote, dashboardUrl,
  })
  await notifyOwner(env, db, {
    organizationId: opts.organizationId,
    template: 'domain_update',
    title: message.title,
    payload: { deep_link: dashboardUrl },
    message,
    whatsappTemplate: 'domain_update',
    // Keyed by what is told and the alert it follows, so two checks that reach the same news send it once.
    idempotencyKey: `${alertKey}${told.status}:${latest?.id ?? 'first'}`,
    auditMetadata: { told },
    entity: { type: 'domain', id: domains[0]?.id ?? root },
    operatorEmails: ['active', 'failed', 'blocked'].includes(told.status) ? platformOperatorEmails(env) : [],
  })
}
