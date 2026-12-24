import React, { useEffect, useState } from 'react'
import { onboardingSubdomainCandidate } from '../../../../shared/onboarding-flow'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { ReadFailure } from '../ReadFailure'
import { Text } from '../Typography'
import type { DashboardHost } from '../host'
import { useMessage, type CatalogInk } from './ink'

/** The website address a business name gets, following the name as it is typed; the server's answer replaces it when another website has that address. */
export function WebsiteAddress({ address, name, host, ink }: { address: NonNullable<CatalogField['website_address']>; name: string; host: DashboardHost; ink: CatalogInk }) {
  const say = useMessage(undefined, host)
  const [answer, setAnswer] = useState<{ name: string; address: string }>()
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const path = 'path' in address && name ? `${address.path}?${new URLSearchParams({ name })}` : ''
  useEffect(() => {
    setFailure('')
    if (!path) return
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const found = await host.request(path, 'GET', undefined, stop.signal) as { address: string }
        if (!stop.signal.aborted) setAnswer({ name, address: found.address })
      } catch (cause) { if (!stop.signal.aborted) setFailure(say(cause, 'read')) }
    }, 250)
    return () => { clearTimeout(timer); stop.abort() }
    // Read again for another name or a retry only.
  }, [path, attempt])
  if (failure) return <ReadFailure message={failure} retry={() => setAttempt(count => count + 1)} color={ink.text} />
  // The line keeps its place while the name is empty, so nothing under it moves on the first letter.
  return <Text testID="website-address" style={{ color: ink.secondary }}>{'address' in address ? address.address
    : answer?.name === name ? answer.address : name ? onboardingSubdomainCandidate(name) + address.suffix : ' '}</Text>
}
