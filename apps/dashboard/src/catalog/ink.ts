import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
export const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)
