declare global {
  interface Window {
    zaraz?: {
      track: (_eventName: string, _params?: Record<string, unknown>) => void
      ecommerce?: (_eventName: string, _params?: Record<string, unknown>) => void
      set: (_key: string, _value: string | undefined | Record<string, string>, _options?: { scope?: 'page' | 'session' | 'persist' }) => void
      consent?: {
        APIReady?: boolean
        modal: boolean
        set: (_preferences: Record<string, boolean>) => void
        getAll: () => Record<string, boolean>
        sendQueuedEvents: () => void
      }
    }
  }
}

export type BrowserPageview = {
  eventId: string
  path: string
  fullPath: string
  enteredAt: number
  durationSent: boolean
  referrer?: string | null
  ga4Dispatched?: boolean
  pageview: Record<string, unknown> | null
  pageviewReady: Promise<boolean>
}

/** The page's address without its fragment, which carries a credential on gift voucher, order and booking links. */
function pageLocation(page: BrowserPageview): string {
  const location = new URL(page.fullPath, window.location.origin)
  location.hash = ''
  return location.href
}

/** The network protocol shared by document visits and Nuxt navigation. */
export function browserPageviewTransport(report: (error: unknown) => false) {
  const send = async (payload: Record<string, unknown>) => {
    const response = await fetch('/api/analytics/track', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
      keepalive: true,
    })
    if (!response.ok) throw new Error(`Analytics collection was rejected (${response.status})`)
    return await response.json() as { ignored?: boolean; ga4_delivery?: { dispatch?: boolean; status?: string; event_name?: string } }
  }

  async function dispatchPageviewToZaraz(page: BrowserPageview, eventName: string): Promise<void> {
    if (page.ga4Dispatched) return
    let deliveryStatus: 'dispatched' | 'failed' = 'dispatched'
    try {
      const zaraz = window.zaraz
      if (!zaraz?.track) throw new Error('Zaraz is unavailable for the recorded pageview')
      const params: Record<string, unknown> = {
        event_id: page.eventId,
        page_location: pageLocation(page),
        engagement_time_msec: Math.max(1, Date.now() - page.enteredAt),
      }
      if (page.referrer) params.page_referrer = page.referrer
      // Start the Zaraz dispatch synchronously so page_view reaches GA before any queued event.
      const pending = zaraz.track(eventName, params)
      page.ga4Dispatched = true
      await pending
    } catch (error) {
      page.ga4Dispatched = false
      deliveryStatus = 'failed'
      report(error)
    }
    await send({ event_id: page.eventId, event_type: 'ga4_delivery', page_path: page.path, delivery_status: deliveryStatus }).catch(report)
  }

  async function deliver(after: Promise<boolean>, page: BrowserPageview): Promise<boolean> {
    await after
    const result = await send(page.pageview!).catch(report)
    if (!result || result.ignored) return false
    const delivery = result.ga4_delivery
    if (delivery?.dispatch) {
      if (!delivery.event_name) {
        report(new Error('The collector dispatched a pageview without its Zaraz event'))
        await send({ event_id: page.eventId, event_type: 'ga4_delivery', page_path: page.path, delivery_status: 'failed' }).catch(report)
      } else {
        await dispatchPageviewToZaraz(page, delivery.event_name)
      }
    }
    return true
  }

  function duration(page: BrowserPageview) {
    if (page.durationSent || !page.pageview) return
    const elapsedMs = Date.now() - page.enteredAt
    const durationSeconds = Math.round(elapsedMs / 1000)
    if (durationSeconds <= 0) return
    page.durationSent = true
    if (page.ga4Dispatched) {
      void window.zaraz?.track?.('user_engagement', {
        engagement_time_msec: Math.max(1, elapsedMs),
        page_location: pageLocation(page),
      })
    }
    const payload = { event_id: page.eventId, event_type: 'duration', page_path: page.path, duration_seconds: durationSeconds }
    void page.pageviewReady.then(recorded => {
      if (!recorded || navigator.sendBeacon?.('/api/analytics/track', new Blob([JSON.stringify(payload)], { type: 'application/json' }))) return
      return send(payload).catch(report)
    })
  }

  return { deliver, duration }
}

export async function postPublicInteraction(payload: Record<string, unknown>) {
  const response = await fetch('/api/public/conversion-events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  })
  if (!response.ok) throw new Error(`Native analytics collection of ${payload.event_name} was rejected (${response.status})`)
  return await response.json() as { ignored?: boolean }
}
