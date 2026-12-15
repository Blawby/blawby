import { defineHandler, HTTPError } from 'nitro'
import { redirect } from 'nitro/h3'
import { buildPostLoginUrl, isDashboardAppPath } from '~/shared/auth/return-target'
import { cloudflareEnv } from '~/server/utils/api-response'
import { readDashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { renderDashboardPage } from '~/server/utils/dashboard-web-page'
import { assertDevRouteAllowed } from '~/server/utils/dev-route-auth'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async (event) => {
  const path = event.url.pathname.replace(/\/+$/, '')
  if (path === '/dashboard') return redirect(buildPostLoginUrl(), 302)
  if (isDashboardAppPath(path)) return redirect(buildPostLoginUrl({ redirect: event.url.pathname + event.url.search }), 302)
  const bindings = event.req.runtime?.cloudflare?.env as Record<string, unknown> | undefined
  if (bindings?.E2E_ALLOW_DEV_ROUTES === 'true' && event.req.headers.get('x-e2e-dashboard-read-failure') === 'true') {
    assertDevRouteAllowed(event)
    throw new HTTPError({ status: 503, message: 'E2E dashboard document read refused' })
  }
  const answer = await readDashboardAnswer(event)
  if ('redirect' in answer) return redirect(answer.redirect, 302)
  return renderDashboardPage(event, event.url, applicationLocale(event), answer, cloudflareEnv(event).NUXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null)
})
