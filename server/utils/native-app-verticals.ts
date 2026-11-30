import type { H3Event } from 'nitro'
import { ALL_VERTICALS, type OrganizationVertical } from '~/utils/vertical-copy'
import { compareAppVersions, parseAppVersion } from '~/server/utils/app-version'

/**
 * The Blawby iOS app decodes a workspace's vertical as an enum, and builds before
 * 1.9.2 failed the whole account list on a value they did not know. A request from
 * the app (it sends X-Blawby-App-Version) is sent only the verticals its build
 * decodes; web and MCP requests carry no header and see every vertical. A vertical
 * added later gets the first app version that decodes it here.
 */
const APP_VERTICAL_SINCE: Partial<Record<OrganizationVertical, string>> = { agency: '1.9.2 (0)' }

/** The verticals this request's client can read, or null for a client that reads every vertical. */
export function readableVerticals(event: H3Event): ReadonlySet<string> | null {
  const header = event.req.headers.get('x-blawby-app-version')
  if (header === null) return null
  // The app-version middleware has already refused a malformed header.
  const installed = parseAppVersion(header)!
  return new Set(ALL_VERTICALS.filter(vertical => {
    const since = APP_VERTICAL_SINCE[vertical]
    return !since || compareAppVersions(installed, parseAppVersion(since)!) >= 0
  }))
}
