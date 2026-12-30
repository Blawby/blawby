import { useCallback, useEffect, useRef, useState } from 'react'
import { useColorScheme } from 'react-native'
import { agreementScreenSchema, type AgreementScreen } from '../../../../shared/booking-agreement-screen'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import type { DashboardHost, DashboardProps } from '../host'

import { useMessage } from '../catalog/ink'
import { inkOf } from '../ink'
export { useMessage }

/** The words a label holds are the server's: a missing one is a contract failure shown to the reader, never a fallback. */
export function words(screen: AgreementScreen) {
  return (key: string, values: Record<string, string | number> = {}) => {
    const label = screen.labels[key]
    if (label === undefined) throw new Error(`The agreement screen has no wording for ${key}.`)
    return label.replace(/\{(\w+)\}/g, (slot, name: string) => String(values[name] ?? slot))
  }
}

export function useInk(colorScheme?: 'light' | 'dark') {
  const system = useColorScheme()
  return inkOf(dashboardPresentation, (colorScheme ?? system) === 'dark' ? 'dark' : 'light')
}

/** The screen's server contract, carried by first paint when available. */
export function useAgreementScreen(host: DashboardHost, documentPath: string, mode: AgreementScreen['mode'], { initialDocument, served }: Pick<DashboardProps, 'initialDocument' | 'served'> = {}) {
  const say = useMessage()
  const parse = useCallback((document: unknown) => {
    const parsed = agreementScreenSchema.parse(document)
    if (parsed.mode !== mode) throw new Error('The server answered with another agreement screen.')
    return parsed
  }, [mode])
  const [screen, setScreen] = useState(() => initialDocument === undefined ? undefined : parse(initialDocument))
  const [failure, setFailure] = useState<unknown>(null)
  const currentHost = useRef(host)
  currentHost.current = host
  const read = useCallback(async () => {
    try {
      setScreen(parse(await currentHost.current.request(documentPath)))
      setFailure(null)
    } catch (cause) { setFailure(cause) }
  }, [documentPath, parse])
  useEffect(() => { if (!served) void read() }, [read, served])
  // The pane around the agreement is titled by it and leaves for the booking it belongs to.
  useEffect(() => { if (screen) currentHost.current.titled?.({ title: screen.title, back_to: screen.back_to }) }, [screen?.title, screen?.back_to])
  // Read while drawing: a refusal says its sentence, anything else throws to the framework's error boundary.
  return { screen, failure: failure === null ? '' : say(failure), read }
}

/** Leaving the screen: the booking's own screen is read again, then opened. */
export async function leave(host: DashboardHost, to: string) {
  host.changed?.()
  await host.openRoute({ to, presentation: 'page', replace: true })
}
