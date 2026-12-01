import { defineHandler } from 'nitro'
import { ANDROID_PACKAGE_NAME } from '~/server/utils/app-version'
import type { CloudflareEnv } from '~/server/utils/auth'

export default defineHandler((event) => {
  const env = event.req.runtime?.cloudflare?.env as Pick<CloudflareEnv, 'ANDROID_APP_LINKS_CERT_SHA256' | 'NUXT_PUBLIC_PLATFORM_DOMAIN'> | undefined
  const fingerprint = env?.ANDROID_APP_LINKS_CERT_SHA256
  if (!fingerprint || event.url.origin !== env?.NUXT_PUBLIC_PLATFORM_DOMAIN) {
    return new Response(null, { status: 404 })
  }
  if (!/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint)) {
    throw new Error('ANDROID_APP_LINKS_CERT_SHA256 must be a colon-separated SHA-256 certificate fingerprint.')
  }
  return Response.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: ANDROID_PACKAGE_NAME, sha256_cert_fingerprints: [fingerprint] },
  }])
})
