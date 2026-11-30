import type { H3Event } from 'nitro'
import type { OrganizationVertical } from '~/utils/vertical-copy'
import { compareAppVersions, parseAppVersion } from '~/server/utils/app-version'

/**
 * Blawby iOS builds before 1.9.2 decode a workspace's vertical as a closed enum and
 * fail the whole account list on a value they do not know. A request from one of
 * them (the app sends X-Blawby-App-Version) is sent only the four verticals those
 * builds decode. 1.9.2 and later read each workspace's `workspace` description
 * instead (utils/workspace-description.ts) and are sent every vertical, as web and
 * MCP requests are. A vertical added later needs no entry here.
 */
const DECODED_BEFORE_1_9_2: ReadonlySet<string> = new Set<OrganizationVertical>(['lodging', 'restaurant', 'service', 'experience'])
const READS_WORKSPACE_DESCRIPTION = parseAppVersion('1.9.2 (0)')!

/** The verticals this request's client can read, or null for a client that reads every vertical. */
export function readableVerticals(event: H3Event): ReadonlySet<string> | null {
  const header = event.req.headers.get('x-blawby-app-version')
  if (header === null) return null
  // The app-version middleware has already refused a malformed header.
  return compareAppVersions(parseAppVersion(header)!, READS_WORKSPACE_DESCRIPTION) >= 0 ? null : DECODED_BEFORE_1_9_2
}
