import { createContext, useCallback, useContext, useState } from 'react'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'

export type CatalogInk = DashboardPresentation['light']
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. */
export const alpha = (hex: string, amount: number) => hex.slice(0, 7) + Math.round(amount * 255).toString(16).padStart(2, '0')
/** A failure said in the document's own catalog wording: the only text of the dashboard's own that may reach a failure line. */
export class Said extends Error {}

type FailureWords = { unreachable: string; write?: string; report?: import('../host').DashboardHost['reportError'] }
export const Unreachable = createContext<FailureWords | undefined>(undefined)

export function responseStatus(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined
  const { statusCode, status } = cause as { statusCode?: unknown; status?: unknown }
  if (typeof statusCode === 'number') return statusCode
  return typeof status === 'number' ? status : undefined
}

export function reportFailedRefresh(cause: unknown, drawn: boolean, report?: import('../host').DashboardHost['reportError']): boolean {
  const status = responseStatus(cause)
  if (!drawn || status === undefined || status < 500 || status >= 600) return false
  void report?.(cause, 'Dashboard background refresh')
  return true
}

/**
 * What a failure line says, of three kinds. The server's sentence about the reader's action: Better Auth's client carries it in the body
 * it rejects with, our API in the error it answers with, which carries its status. A failure said in the catalog's wording. A request that
 * never reached the server: the shell's `unreachable` sentence. Anything else is a defect,
 * rethrown for the framework's error boundary.
 */
export function isUnreachable(cause: unknown): boolean {
  return cause instanceof Error && (cause as { unreachable?: unknown }).unreachable === true
}
export function responseRefusal(cause: unknown): string | undefined {
  const transport = cause as { status?: number; statusCode?: number; worded?: boolean; error?: { message?: unknown } } | null
  const said = transport?.error?.message
  if (typeof said === 'string' && said.trim() && typeof transport?.status === 'number' && transport.status >= 400 && transport.status < 500) return said
  if (cause instanceof Error && cause.message.trim() && transport?.worded !== false && typeof transport?.statusCode === 'number' && transport.statusCode >= 400 && transport.statusCode < 500) return cause.message
}

export const message = (cause: unknown, unreachable: string) => {
  const refusal = responseRefusal(cause)
  if (refusal) return refusal
  if (cause instanceof Said) return cause.message
  if (unreachable && isUnreachable(cause)) return unreachable
  throw cause
}

/** An action can fail outside React's render. Show a refusal or deliver the defect to the route boundary on the next render. */
export function useMessage(supplied?: FailureWords) {
  const inherited = useContext(Unreachable)
  const words = supplied ?? inherited
  const unreachable = words?.unreachable ?? ''
  const write = words?.write
  const report = words?.report
  const [defect, setDefect] = useState<{ cause: unknown }>()
  if (defect) throw defect.cause
  return useCallback((cause: unknown, action?: 'write') => {
    try { return message(cause, unreachable) } catch (reason) {
      const writeResponse = reason instanceof Error && 'writeResponse' in reason
        ? reason.writeResponse === true : action === 'write' && responseStatus(reason) !== undefined
      if (write && writeResponse) {
        void report?.(reason, 'Dashboard write')
        return write
      }
      setDefect({ cause: reason })
      return ''
    }
  }, [unreachable, write, report])
}
