import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
export const tones = (ink: CatalogInk) => ({ success: ink.rating_accent, neutral: ink.secondary, warning: ink.warning_accent, error: ink.accent })
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. */
export const alpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')
/** A failure said in the document's own catalog wording: the only text of the dashboard's own that may reach a failure line. */
export class Said extends Error {}

/**
 * What a failure line says, of three kinds. The server's sentence about the reader's action: Better Auth's client carries it in the body
 * it rejects with, our API in the error it answers with, which carries its status. A failure the document names: one said in its catalog
 * wording, or a request that never reached the server where the caller has the document's label for it. Anything else is a defect,
 * rethrown for the framework's error boundary.
 */
export const message = (cause: unknown, unreachable?: string) => {
  const said = (cause as { error?: { message?: unknown } } | null)?.error?.message
  if (typeof said === 'string' && said) return said
  if (cause instanceof Said) return cause.message
  if (cause instanceof Error && typeof (cause as { statusCode?: unknown }).statusCode === 'number') return cause.message
  if (unreachable !== undefined && cause instanceof Error && (cause as { unreachable?: unknown }).unreachable === true) return unreachable
  throw cause
}
