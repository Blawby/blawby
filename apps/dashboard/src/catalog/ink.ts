import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
// Better Auth's client throws with the response's status text; what the server said is the body it carries.
export const message = (cause: unknown) => {
  const said = (cause as { error?: { message?: unknown } } | null)?.error?.message
  return typeof said === 'string' && said ? said : cause instanceof Error ? cause.message : String(cause)
}
