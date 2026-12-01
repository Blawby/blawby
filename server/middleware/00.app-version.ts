import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import type { CloudflareEnv } from '~/server/utils/auth'
import { compareAppVersions, parseAppVersion } from '~/server/utils/app-version'

function versionError(status: number, code: string, message: string) {
  return jsonResponse({ error: true, status, message, data: { code } }, {
    status, headers: { 'cache-control': 'no-store' },
  })
}

export default defineHandler((event) => {
  if (!event.url.pathname.startsWith('/api/')) return
  const platform = event.req.headers.get('x-blawby-app-platform')
  const installed = event.req.headers.get('x-blawby-app-version')
  if (platform === null && installed === null) return
  if (platform === 'android') {
    const code = installed?.match(/^.+ \(([1-9]\d{0,9})\)$/)?.[1]
    if (!code || Number(code) > 2_147_483_647) {
      return versionError(400, 'INVALID_APP_VERSION', 'Expected the Android version name and version code.')
    }
    return
  }
  if (platform !== null && platform !== 'ios') {
    return versionError(400, 'INVALID_APP_PLATFORM', 'Invalid Blawby app platform header.')
  }
  // Released iOS builds send their version without a platform header.
  const version = parseAppVersion(installed ?? '')
  if (!version) {
    return versionError(400, 'INVALID_APP_VERSION', 'Invalid Blawby app version header.')
  }
  event.context.iosAppVersion = version
  const env = event.req.runtime?.cloudflare?.env as Pick<CloudflareEnv, 'IOS_MINIMUM_VERSION'> | undefined
  const minimum = env?.IOS_MINIMUM_VERSION
  if (minimum === undefined || minimum === '') return
  const supported = typeof minimum === 'string' ? parseAppVersion(minimum) : null
  if (!supported) {
    return versionError(500, 'INVALID_IOS_MINIMUM_VERSION', 'The minimum supported iOS version is invalid.')
  }
  if (compareAppVersions(version, supported) < 0) {
    return versionError(426, 'APP_UPDATE_REQUIRED', 'Update Blawby to continue using the app.')
  }
})
