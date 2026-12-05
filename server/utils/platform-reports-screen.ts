import type { H3Event } from 'nitro'
import { listContentReports, type ContentReport } from '~/server/domain/content-reports'
import { applicationLocale } from '~/server/utils/localization'
import { requirePlatformReportsAccess } from '~/server/utils/platform-reports-access'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { platformReportsEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { formatTimestamp } from '~/utils/timezone'

const STATUSES = ['open', 'removed', 'dismissed'] as const

/** Content reports from every business, decided by Blawby staff: a filter by status, then each report with the two decisions an open one takes. */
export async function readPlatformReportsScreen(event: H3Event, slug: string, status: string): Promise<CatalogScreenDocument> {
  const { db } = await requirePlatformReportsAccess(event)
  const current = STATUSES.find(value => value === status) ?? 'open'
  const reports = await listContentReports(db, current)
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const statusLabels = { open: platformText(locale, 'cms_semantics.report_open'), removed: t('removed'), dismissed: t('dismissed') }
  const base = `/dashboard/${encodeURIComponent(slug)}/platform-reports`
  const filter = STATUSES.map((value): CatalogRow => ({
    id: `status:${value}`, label: statusLabels[value], group: 'status', to: `${base}?status=${value}`,
    document: { kind: 'catalog_screen', endpoint: platformReportsEndpoint(slug, value) }, ...value === current ? { icon: 'i-lucide-check' } : {},
  }))
  const decide = (report: ContentReport, decision: 'remove' | 'dismiss', label: string): CatalogRow => ({
    id: `${decision}:${report.id}`, label, group: `report:${report.id}`,
    action: { kind: 'request', label, requests: [{ path: `/api/dashboard/platform-reports/${encodeURIComponent(report.id)}/resolve`, method: 'POST', body: { decision } }] },
  })
  const rows = reports.flatMap((report): CatalogRow[] => {
    const group = `report:${report.id}`
    const kind = report.subject === 'conversation' ? (report.blocked ? t('guest_blocked') : t('guest_conversation')) : t('team_message')
    const reporter = report.reporter ? `${report.reporter.name} (${report.reporter.email})` : t('a_deleted_account')
    const author = report.author ? t('written_by_value_1_value_2', { value_1: report.author.name, value_2: report.author.email }) + (report.author.banned ? ` ${t('banned')}` : '') : ''
    return [
      { id: `report:${report.id}`, label: `${kind} · ${report.organization_name}`, heading: true, group, summary: t('value_1_utc', { value_1: formatTimestamp(report.created_at, locale, 'UTC') }) },
      { id: `by:${report.id}`, label: `${t('reported_by_value_1', { value_1: reporter })}${author}`, group },
      { id: `reason:${report.id}`, label: t('reason_3425d1'), value: report.reason, group },
      { id: `excerpt:${report.id}`, label: report.excerpt, group },
      ...report.status === 'open' ? [decide(report, 'remove', t('remove_and_ban')), decide(report, 'dismiss', t('dismiss'))] : [],
    ]
  })
  return {
    title: t('platform_reports'), presentation: dashboardPresentation, fields: [],
    intro: { rows: [{ id: 'about', label: t('what_members_reported_about_guests_and_teammates_and_the_guests_they_blocked') }] },
    groups: [{ id: 'status', label: '' }, { id: 'none', label: '' }, ...reports.map(report => ({ id: `report:${report.id}`, label: '' }))],
    rows: [...filter, ...reports.length ? rows : [{ id: 'none', label: t('no_value_1_reports', { value_1: statusLabels[current] }), group: 'none' }]],
  }
}
