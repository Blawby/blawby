import { refusal } from '../host'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. */
export const alpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')
/**
 * What a failure line says: the server's own sentence about the reader's action, and nothing else. Better Auth's client carries
 * it in the body it rejects with; our API in a refusal. Anything else is a defect, rethrown for the framework's error boundary.
 */
export const message = (cause: unknown) => {
  const said = (cause as { error?: { message?: unknown } } | null)?.error?.message
  if (typeof said === 'string' && said) return said
  if (refusal(cause)) return (cause as Error).message
  throw cause
}
