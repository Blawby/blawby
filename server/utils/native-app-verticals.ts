import type { H3Event } from 'nitro'
import type { OrganizationVertical } from '~/utils/vertical-copy'

/**
 * The verticals the released Blawby iOS app decodes. A build decodes `vertical`
 * as an enum and fails the whole account list on a value it does not know, so a
 * request from the app (it sends X-Blawby-App-Version) is never sent a workspace
 * or an onboarding choice of any other vertical. Add a vertical here only once
 * every supported build decodes it, and raise IOS_MINIMUM_VERSION first if
 * needed. Web and MCP requests carry no header and see every vertical.
 */
const RELEASED_APP_VERTICALS: ReadonlySet<string> = new Set<OrganizationVertical>(['lodging', 'restaurant', 'service', 'experience'])

/** The verticals this request's client can read, or null for a client that reads every vertical. */
export function readableVerticals(event: H3Event): ReadonlySet<string> | null {
  return event.req.headers.get('x-blawby-app-version') === null ? null : RELEASED_APP_VERTICALS
}
