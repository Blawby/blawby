import { createContext, useCallback, useContext, useState } from 'react'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. */
export const alpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')
/** A failure said in the document's own catalog wording: the only text of the dashboard's own that may reach a failure line. */
export class Said extends Error {}

/** The shell's sentence for a request that never reached the server: its workspace description's `unreachable_label`. */
export const Unreachable = createContext<string | undefined>(undefined)
export const useUnreachable = () => useContext(Unreachable) ?? ''

/**
 * What a failure line says, of three kinds. The server's sentence about the reader's action: Better Auth's client carries it in the body
 * it rejects with, our API in the error it answers with, which carries its status. A failure said in the catalog's wording. A request that
 * never reached the server: the shell's `unreachable` sentence. Anything else is a defect,
 * rethrown for the framework's error boundary.
 */
export function isUnreachable(cause: unknown): boolean {
  return cause instanceof Error && (cause as { unreachable?: unknown }).unreachable === true
}
export const message = (cause: unknown, unreachable: string) => {
  const transport = cause as { status?: number; statusCode?: number; error?: { message?: unknown } } | null
  const said = transport?.error?.message
  if (typeof said === 'string' && said && typeof transport?.status === 'number' && transport.status >= 400 && transport.status < 500) return said
  if (cause instanceof Said) return cause.message
  if (cause instanceof Error && typeof transport?.statusCode === 'number' && transport.statusCode >= 400 && transport.statusCode < 500) return cause.message
  if (unreachable && isUnreachable(cause)) return unreachable
  throw cause
}

/** An action can fail outside React's render. Show a refusal or deliver the defect to the route boundary on the next render. */
export function useMessage(label?: string) {
  const inherited = useUnreachable()
  const unreachable = label ?? inherited
  const [defect, setDefect] = useState<{ cause: unknown }>()
  if (defect) throw defect.cause
  return useCallback((cause: unknown) => {
    try { return message(cause, unreachable) } catch (reason) {
      setDefect({ cause: reason })
      return ''
    }
  }, [unreachable])
}
