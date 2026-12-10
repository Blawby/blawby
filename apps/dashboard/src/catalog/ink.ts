import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. */
export const alpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')
// Better Auth's client throws with the response's status text; what the server said is the body it carries.
export const message = (cause: unknown) => {
  const said = (cause as { error?: { message?: unknown } } | null)?.error?.message
  return typeof said === 'string' && said ? said : cause instanceof Error ? cause.message : String(cause)
}
