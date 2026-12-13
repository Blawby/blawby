import { createContext, useCallback, useContext, useState } from 'react'
import type { DashboardPresentation } from '../../../../shared/dashboard-presentation'
import { dashboardInkAlphaVariables, inkAtAlpha } from '../../../../shared/dashboard-web-css'

export type CatalogInk = DashboardPresentation['light']
export const tones = (ink: CatalogInk) => ({ success: ink.rating_accent, neutral: ink.secondary, warning: ink.warning_accent, error: ink.accent })
/** A palette colour at an alpha, for a shadow or a photo's page dots: never for words, which take a token as it is. On the web a colour that changes
 * with the mode is its page's custom property, and its alphas are properties of their own (shared/dashboard-web-css.ts). */
export function alpha(color: string, amount: number) {
  const variable = /^var\((--ink-[a-z-]+)\)$/.exec(color)
  if (!variable) return inkAtAlpha(color, amount)
  const name = `${variable[1]}-${Math.round(amount * 100)}`
  if (!dashboardInkAlphaVariables.has(name)) throw new Error(`${name} is not one of the page's colours: add it to shared/dashboard-web-css.ts`)
  return `var(${name})`
}
/** The mode the screen draws in, for a document's own light and dark pairs (a chart's parts, a swatch). */
export const InkScheme = createContext<'light' | 'dark' | undefined>(undefined)
export function useInkScheme(): 'light' | 'dark' {
  const scheme = useContext(InkScheme)
  if (!scheme) throw new Error('A screen drawing a light and dark pair is not inside InkScheme')
  return scheme
}
/** A failure said in the document's own catalog wording: the only text of the dashboard's own that may reach a failure line. */
export class Said extends Error {}

type FailureWords = { unreachable: string; write?: string; read?: string; retry?: string; report?: import('../host').DashboardHost['reportError'] }
export const Unreachable = createContext<FailureWords | undefined>(undefined)

export function responseStatus(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined
  const { statusCode, status } = cause as { statusCode?: unknown; status?: unknown }
  if (typeof statusCode === 'number') return statusCode
  return typeof status === 'number' ? status : undefined
}

export function accessLost(cause: unknown): boolean {
  const status = responseStatus(cause)
  return status === 401 || status === 403 || status === 404
}

export function useRetryLabel() { return useContext(Unreachable)?.retry }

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
export function useMessage(supplied?: FailureWords, host?: Pick<import('../host').DashboardHost, 'reportError'>) {
  const inherited = useContext(Unreachable)
  const words = supplied ?? inherited
  const unreachable = words?.unreachable ?? ''
  const write = words?.write
  const read = words?.read
  const report = host?.reportError ?? words?.report
  const [defect, setDefect] = useState<{ cause: unknown }>()
  if (defect) throw defect.cause
  return useCallback((cause: unknown, action?: 'write' | 'read', fallback?: string) => {
    if (action === 'read' && (responseStatus(cause) !== undefined || isUnreachable(cause))) {
      if (!report) throw new Error('Dashboard read failures require a reporter', { cause })
      void report(cause, 'Dashboard background refresh')
      return (isUnreachable(cause) && unreachable) || fallback || read || responseRefusal(cause) || message(cause, unreachable)
    }
    try { return message(cause, unreachable) } catch (reason) {
      const writeResponse = reason instanceof Error && 'writeResponse' in reason
        ? reason.writeResponse === true : action === 'write' && responseStatus(reason) !== undefined
      if (write && writeResponse) {
        if (!report) throw new Error('Dashboard write failures require a reporter', { cause: reason })
        void report(reason, 'Dashboard write')
        return write
      }
      setDefect({ cause: reason })
      return ''
    }
  }, [unreachable, write, read, report])
}
