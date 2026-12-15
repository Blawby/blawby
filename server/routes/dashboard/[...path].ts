import { platformText } from '~/shared/platform-locales'
import { dashboardAppWords } from '~/shared/dashboard-app-words'
import { defineHandler } from 'nitro'
import { redirect } from 'nitro/h3'
import { useStorage } from 'nitro/storage'
import { buildPostLoginUrl, isDashboardAppPath } from '~/shared/auth/return-target'
import { calendarDocumentRenderers, dashboardDocumentTitle, dashboardTabTitle, DASHBOARD_PAYLOAD_ELEMENT, type DashboardPage } from '~/shared/dashboard-first-paint'
import { resolveDashboardLevels } from '~/shared/dashboard-route'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { DASHBOARD_INK_STYLE, dashboardInkCss, dashboardThemeScript, dashboardWidthCss } from '~/shared/dashboard-web-css'
import { cloudflareEnv } from '~/server/utils/api-response'
import { readDashboardAnswer, type DashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { applicationLocale } from '~/server/utils/localization'
import { isRecord } from '~/server/utils/type-guards'
import { isNotFoundError } from '~/utils/errors'

/** The Expo app's page, its fonts' CSS, the scripts of its root layout and those of each kind of screen (scripts/build-expo-web.mjs). */
interface ExpoWebPage { html: string; fonts: string; font_preloads: string[]; route: string[]; screens: Record<string, string[]> }
let page: Promise<ExpoWebPage> | undefined
const readPage = () => page ??= useStorage('assets:expo-web').getItem<ExpoWebPage>('page.json').then((value) => {
  if (!value) throw new Error('The dashboard web build is missing (scripts/build-expo-web.mjs)')
  return value
})

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Every dashboard URL on the web: the Expo app's page with what the server read for the URL, so the browser draws it without a request. The addresses
 * with no business of their own go through the authenticated entry router; another address redirects; an address that is no screen is not found.
 */
export default defineHandler(async (event) => {
  const path = event.url.pathname.replace(/\/+$/, '')
  if (path === '/dashboard') return redirect(buildPostLoginUrl(), 302)
  if (isDashboardAppPath(path)) return redirect(buildPostLoginUrl({ redirect: `${event.url.pathname}${event.url.search}` }), 302)
  const [answer, expo] = await Promise.all([readDashboardAnswer(event).catch((cause: unknown): DashboardAnswer => {
    if (!isNotFoundError(cause)) throw cause
    const data = isRecord(cause) ? cause.data : undefined
    return { notFound: isRecord(data) && data.code === 'ORGANIZATION_NOT_FOUND' ? 'business' : 'page', context: null }
  }), readPage()])
  if ('redirect' in answer) return redirect(answer.redirect, 302)
  const locale = applicationLocale(event)
  const levels = resolveDashboardLevels(event.url.pathname + event.url.search)
  // The panes the page opens beside its own (a conversation, its reservation) draw from the same first paint, so their screens' scripts download too.
  const opened = 'paint' in answer ? answer.paint.opened.flatMap(url => resolveDashboardLevels(url)) : []
  const level = levels.at(-1)
  const document = level && 'paint' in answer ? answer.paint.documents[level.documentPath] : undefined
  const title = dashboardTabTitle(dashboardDocumentTitle(document), level?.org ? answer.context?.organization.name : undefined)
  const payload: DashboardPage = { app_words: dashboardAppWords(key => platformText(locale, 'cms.' + key)), context: answer.context, ...'paint' in answer && { paint: answer.paint },
    ...'notFound' in answer && { not_found: { path, state: answer.notFound } },
    vapid_public_key: cloudflareEnv(event).NUXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null }
  const paneScripts = [...levels, ...opened].flatMap(level => {
    const scripts = expo.screens[level.screen] ?? expo.screens.today!
    return level.screen === 'business_calendar'
      ? [...scripts, ...calendarDocumentRenderers(payload.paint?.documents[level.documentPath]).flatMap(renderer => expo.screens[renderer]!)] : scripts
  })
  // The page's colours are its workspace's, as the shell draws them: the business's, an account page's own, or the platform's where there is neither.
  const presentation = answer.context?.organization.workspace.presentation ?? payload.paint?.personal_workspace.presentation ?? dashboardPresentation
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    '<meta name="robots" content="noindex, nofollow">',
    // The scripts of the screens the page opens on download beside the app's own (a screen with no code of its own draws as Today does). They come
    // before the page's CSS, so the browser finds every one of them in the page's first bytes.
    ...[...new Set([...expo.route, ...paneScripts])].map(src => `<link rel="preload" as="script" href="${src}">`),
    ...expo.font_preloads.map(src => `<link rel="preload" as="font" type="font/woff2" href="${src}" crossorigin>`),
    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="Blawby">',
    // The page's CSS holds each mode's colours, the shell's arrangement for the width and the fonts. The body has no margin from the start, as React
    // Native Web's reset leaves it once the scripts run, so nothing moves then. Text is drawn with grayscale smoothing, as on every other Blawby page.
    `<style id="${DASHBOARD_INK_STYLE}">${dashboardInkCss(presentation)}</style>`,
    `<style>body{margin:0;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}${dashboardWidthCss}${expo.fonts}</style>`,
    '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/platform/blawby-180.png">',
  ].join('')
  return new Response(expo.html
    .replace('<html lang="en">', `<html lang="${locale}">`)
    .replace(/<title>[^<]*<\/title>/, () => head)
    // The mode the reader chose, on the root before anything is drawn: the head's last element, alone, so a browser that refuses storage stops
    // only this script.
    .replace('</head>', () => `<script>${dashboardThemeScript}</script></head>`)
    .replace('</body>', () => `<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script></body>`), {
    status: 'notFound' in answer ? 404 : 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
  })
})
