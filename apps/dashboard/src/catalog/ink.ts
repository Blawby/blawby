import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'
import type { DashboardHost } from '../host'

export type CatalogInk = DashboardPresentation['light']
export const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

/** A refused request that names where the reader approves what it needs (a paid cancellation's full refund, a 409) opens that screen; any other failure is shown. */
export function showFailure(cause: unknown, host: Pick<DashboardHost, 'openRoute'>, show: (text: string) => void) {
  const failure = cause as { statusCode?: unknown; data?: { data?: { financial_approval_url?: unknown } } } | null
  const approval = failure?.statusCode === 409 ? failure.data?.data?.financial_approval_url : undefined
  if (typeof approval !== 'string' || !approval.startsWith('/dashboard/')) { show(message(cause)); return }
  host.openRoute({ to: approval, presentation: 'page' }).catch((error: unknown) => show(message(error)))
}
