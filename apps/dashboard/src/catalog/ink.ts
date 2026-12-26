import { createContext, useCallback, useContext, useState } from 'react'
import { responseStatus } from '../../../../shared/error-telemetry'
import { dashboardRefusalDetails } from '../../../../shared/dashboard-first-paint'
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

type FailureWords = { unreachable: string; write?: string; unconfirmed?: string; read?: string; retry?: string; report?: import('../host').DashboardHost['reportError'] }
export const Unreachable = createContext<FailureWords | undefined>(undefined)
/** The address of the pane a screen draws in. A screen outside any pane has none: its reads are always its own. */
export const DocumentReadAddress = createContext<string | undefined>(undefined)
const documentReadAddresses = new WeakMap<object, Set<string>>()

/** A pane can be at another address by the time one of its reads is refused: its request tags every read with the addresses that asked for it. */
export function refusedAt(cause: unknown, address: string): never {
  if (cause && typeof cause === 'object') documentReadAddresses.set(cause, (documentReadAddresses.get(cause) ?? new Set<string>()).add(address))
  throw cause
}

/**
 * A screen's own document read that the server refused for this reader, which Try again cannot change: 401 (the session ended), 403 (not
 * theirs to open) or 404 (not there). Thrown to the dashboard route's boundary, which draws the status's screen with its way back. Only the
 * document read raises it; any other read says its failure in place.
 */
export class RefusedRead extends Error {
  readonly details: ReturnType<typeof dashboardRefusalDetails>

  constructor(readonly status: 401 | 403 | 404, readonly code: string | undefined, cause: unknown, readonly addresses: ReadonlySet<string> | undefined) {
    super(`Dashboard document read refused (${status})`, { cause })
    this.details = dashboardRefusalDetails((cause as { data?: unknown } | undefined)?.data)
  }
}

/** The status of a refused document read, for the dashboard route's boundary; anything else is not one. */
export function readRefused(cause: unknown): RefusedRead | undefined {
  return cause instanceof RefusedRead ? cause : undefined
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
/** A write the server took whose answer was cut short: what it answered is not known. `reread` reads the documents it changed again. */
type Written = Error & { written: true; reread?(): void }
export function isWritten(value: unknown): value is Written {
  return value instanceof Error && (value as { written?: unknown }).written === true
}
/** For a write whose screen is drawn again from what is stored: a lost answer comes back as itself, which `isWritten` tells from an answer. Without this it is a failure the form says. */
export const writeDone = (host: Pick<import('../host').DashboardHost, 'reportError'>) => (cause: unknown): Written => {
  if (!isWritten(cause)) throw cause
  void host.reportError(cause, 'Saved form completion')
  return cause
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
  const address = useContext(DocumentReadAddress)
  const words = supplied ?? inherited
  const unreachable = words?.unreachable ?? ''
  const write = words?.write
  const unconfirmed = words?.unconfirmed
  const read = words?.read
  const report = host?.reportError ?? words?.report
  const [defect, setDefect] = useState<{ cause: unknown }>()
  if (defect) {
    const refused = readRefused(defect.cause)
    if (!refused || address === undefined || refused.addresses?.has(address)) throw defect.cause
    if (!refused.addresses) throw new Error('A pane screen read its document without its pane\'s request', { cause: defect.cause })
    // The refusal of a read made at an address this pane has left.
    setDefect(undefined)
  }
  /**
   * `document`: the screen's own document read; a refused status opens its screen, anything else says the catalog sentence. `read`: any other
   * read, said in place in the catalog's words and never replacing the screen. Both report and never show the server's message, code or status.
   * `write`: a change, which may say the server's refusal sentence; with none, its own catalog sentence (fallback) or the shell's.
   */
  return useCallback((cause: unknown, action?: 'write' | 'read' | 'document', fallback?: string) => {
    if (isWritten(cause) && unconfirmed && action !== 'read' && action !== 'document') {
      if (!report) throw new Error('Dashboard write failures require a reporter', { cause })
      void report(cause, 'Dashboard write')
      cause.reread?.()
      return fallback ?? unconfirmed
    }
    if ((action === 'read' || action === 'document') && (responseStatus(cause) !== undefined || isUnreachable(cause))) {
      if (!report) throw new Error('Dashboard read failures require a reporter', { cause })
      void report(cause, 'Dashboard background refresh')
      const status = responseStatus(cause)
      if (action === 'document' && (status === 401 || status === 403 || status === 404)) {
        const code = (cause as { code?: unknown }).code
        const addresses = cause && typeof cause === 'object' ? documentReadAddresses.get(cause) : undefined
        setDefect({ cause: new RefusedRead(status, typeof code === 'string' ? code : undefined, cause, addresses) })
        return ''
      }
      const said = (isUnreachable(cause) && unreachable) || fallback || read
      if (said) return said
      setDefect({ cause: new Error('A dashboard read failed with no catalog sentence to say it', { cause }) })
      return ''
    }
    try { return message(cause, unreachable) } catch (reason) {
      const writeResponse = reason instanceof Error && 'writeResponse' in reason
        ? reason.writeResponse === true : action === 'write' && responseStatus(reason) !== undefined
      // A change that failed with no refusal sentence says its own catalog sentence, else the shell's.
      const said = fallback || write
      if (said && writeResponse) {
        if (!report) throw new Error('Dashboard write failures require a reporter', { cause: reason })
        void report(reason, 'Dashboard write')
        return said
      }
      setDefect({ cause: reason })
      return ''
    }
  }, [unreachable, write, unconfirmed, read, report])
}
