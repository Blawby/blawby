import { platformText } from '~/shared/platform-locales'
import { dashboardAppWords } from '~/shared/dashboard-app-words'
import { getEventContext, type HTTPEvent } from 'nitro/h3'
import { useStorage } from 'nitro/storage'
import { calendarDocumentRenderers, calendarHomesOperation, dashboardInitialUnread, dashboardDocumentTitle, dashboardTabTitle, DASHBOARD_PAYLOAD_ELEMENT, type DashboardPage, type DashboardUnavailable } from '~/shared/dashboard-first-paint'
import { ACCOUNT_CONVERSATION_LEVEL_ID, CONVERSATION_LEVEL_ID, resolveDashboardLevels } from '~/shared/dashboard-route'
import type { DashboardLayoutNode, LayoutDocument } from '~/shared/dashboard-layout'
import { dashboardFontFamily, dashboardPresentation, readAheadRoutes } from '~/shared/dashboard-presentation'
import { DASHBOARD_INK_STYLE, dashboardInkCss, dashboardThemeScript, dashboardWidthCss, dashboardWidthQueries } from '~/shared/dashboard-web-css'
import type { DashboardAnswer } from '~/server/utils/dashboard-first-paint'
import { dashboardNavCss } from '~/shared/dashboard-web-nav'
import { dashboardNavSymbols, writeDashboardStaticFrame } from './dashboard-static-frame'
import { applicationLocale } from '~/server/utils/localization'
import { oncePerRequest } from '~/server/utils/request-scope'
import { personalWorkspace } from '~/server/utils/workspace-description'

/** Scripts for the two shared layouts, the active Expo route and the document screens (scripts/build-expo-web.mjs). */
interface ExpoWebPage { html: string; fonts: string; font_preloads: string[]; layouts: string[]; routes: Record<string, string[]>; screens: Record<string, string[]> }
let page: Promise<ExpoWebPage & { bootstrap: string[]; entry: string; beforeEntry: string; fromEntry: string }> | undefined
const readPage = () => page ??= useStorage('assets:expo-web').getItem<ExpoWebPage>('page.json').then((value) => {
  if (!value) throw new Error('The dashboard web build is missing (scripts/build-expo-web.mjs)')
  // The export's HTML lists the bootstrap scripts in execution order.
  const bootstrap = [...value.html.matchAll(/<script src="(\/_expo\/static\/js\/web\/[^"<>]+\.js)" defer><\/script>/g)].map(([, src]) => src!)
  const entries = bootstrap.filter(src => /^\/_expo\/static\/js\/web\/entry-[a-f0-9]+\.js$/.test(src))
  if (entries.length !== 1) throw new Error('The dashboard web build must name exactly one deferred Expo entry')
  const entry = entries[0]!
  const tag = `<script src="${entry}" defer></script>`
  const at = value.html.indexOf(tag)
  if (at < 0 || value.html.lastIndexOf(tag) !== at) throw new Error('Cannot locate the deferred Expo entry tag')
  const beforeEntry = value.html.slice(0, at)
  const fromEntry = `<script src="${entry}" defer fetchpriority="high"></script>` + value.html.slice(at + tag.length)
  return { ...value, bootstrap, entry, beforeEntry, fromEntry }
})

/** What a page holds whatever its rows say: the web build's page and the personal workspace. A page asks for it while D1 answers. */
export const readPersonalWorkspace = (event: HTTPEvent) => oncePerRequest(event, 'dashboard-personal-workspace', async () => {
  const workspace = personalWorkspace(applicationLocale(event))
  await readPage()
  return workspace
})

/** Blawby's own pictures a layout shows, in its order: the art of a job's row, the mark on a guest's. */
function layoutArt(document: unknown): string[] {
  const layout = (document as Partial<LayoutDocument> | null | undefined)?.screen?.layout
  const art = (node: DashboardLayoutNode): string[] => [...node.kind === 'image' && node.url?.startsWith('/images/') ? [node.url] : [], ...node.children?.flatMap(art) ?? []]
  return layout ? [...new Set(art(layout.body))] : []
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Assemble the same Expo document for a successful read or an HTTP error. */
export async function renderDashboardPage(event: HTTPEvent, url: URL, locale: string,
  answer: Exclude<DashboardAnswer, { redirect: string }> | { context: null; unavailable: DashboardUnavailable; status: number; return_to?: string },
  vapidPublicKey: string | null = null,
) {
  getEventContext(event).dashboardPageAssembly = true
  const expo = await readPage()
  const requested = url.pathname + url.search
  const levels = 'paint' in answer ? answer.levels : []
  // The panes the page opens beside its own (a conversation, its reservation) draw from the same first paint, so their screens' scripts download too.
  const opened = 'paint' in answer ? answer.paint.opened.flatMap(url => resolveDashboardLevels(url)) : []
  const level = levels.at(-1)
  // The viewport may open a beside pane. A normalized URL is already in the payload.
  const entryAddress = level && (level.id === CONVERSATION_LEVEL_ID || level.id === ACCOUNT_CONVERSATION_LEVEL_ID || level.id === 'organization-billing') && 'paint' in answer && answer.paint.opened[0]
  const entryScript = entryAddress ? `<script>
{
  const element = document.getElementById(${JSON.stringify(DASHBOARD_PAYLOAD_ELEMENT)})
  const payload = JSON.parse(element.textContent)
  if (matchMedia(${JSON.stringify(dashboardWidthQueries.lg)}).matches) payload.paint.url = payload.paint.opened.shift()
  if (payload.paint.url !== location.pathname + location.search) {
    history.replaceState(history.state, '', payload.paint.url + location.hash)
    element.textContent = JSON.stringify(payload)
  }
}
</script>` : 'paint' in answer && answer.paint.url !== requested ? `<script>
{
  const url = ${JSON.stringify(answer.paint.url).replace(/</g, '\\u003c')}
  if (url !== location.pathname + location.search) history.replaceState(history.state, '', url + location.hash)
}
</script>` : ''
  const document = level && 'paint' in answer ? answer.paint.documents[level.documentPath] : undefined
  const screenTitle = dashboardDocumentTitle(document)
  const title = dashboardTabTitle(screenTitle, level?.org ? answer.context?.organization.name : undefined)
  const failure = 'unavailable' in answer && answer.unavailable === 'read' ? personalWorkspace(locale).chrome : undefined
  const unavailable = 'unavailable' in answer ? answer.unavailable : 'notFound' in answer ? answer.notFound : undefined
  const payload: DashboardPage = { app_words: dashboardAppWords(key => platformText(locale, 'cms.' + key)), context: answer.context, ...'paint' in answer && { paint: answer.paint },
    ...unavailable && { unavailable: { url: requested, state: unavailable, ...'return_to' in answer && { return_to: answer.return_to }, ...'detail' in answer && { detail: answer.detail } } },
    ...failure && { read_failure: { title: failure.page_failure_label, image: failure.load_failure_image, retry_label: failure.retry_label } },
    vapid_public_key: vapidPublicKey }
  const paneScripts = [...levels, ...opened].flatMap(level => {
    const scripts = expo.screens[level.screen] ?? expo.screens.today!
    return level.screen === 'business_calendar'
      ? [...scripts, ...calendarDocumentRenderers(payload.paint?.documents[level.documentPath]).flatMap(renderer => expo.screens[renderer]!)] : scripts
  })
  const leaf = url.pathname.replace(/\/+$/, '').split('/').slice(3).join('/') || 'index'
  const route = Object.hasOwn(expo.routes, leaf) ? expo.routes[leaf]! : expo.routes['[...path]']!
  const screenScripts = [...new Set([...expo.layouts, ...route, ...paneScripts])].filter(src => !expo.bootstrap.includes(src))
  // Conversations can open before the shell's idle read. Give their scripts lower priority than the visible page.
  const conversationScripts = readAheadRoutes(document).some(to => resolveDashboardLevels(to).some(next =>
    next.id === CONVERSATION_LEVEL_ID || next.id === ACCOUNT_CONVERSATION_LEVEL_ID))
    ? expo.screens.catalog!.filter(src => !screenScripts.includes(src) && !expo.bootstrap.includes(src)) : []
  const homes = level?.screen === 'business_calendar' && calendarHomesOperation(document)
  const status = 'status' in answer ? answer.status : 'notFound' in answer ? 404 : 200
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' })
  if (status === 200) {
    // Cloudflare can reuse these links as 103 Early Hints. They carry only immutable public assets.
    const scripts = new Set([expo.entry, ...expo.bootstrap, ...screenScripts])
    const fonts = homes ? expo.font_preloads.map(src => `<${src}>; rel=preload; as=font; type="font/woff2"; crossorigin; fetchpriority=high`) : []
    headers.set('Link', [...fonts, ...[...scripts].map(src => `<${src}>; rel=preload; as=script${src === expo.entry && !homes ? '; fetchpriority=high' : ''}`)].join(', '))
  }
  // The page's colours are its workspace's, as the shell draws them: the business's, an account page's own, or the platform's where there is neither.
  const presentation = answer.context?.organization.workspace.presentation ?? payload.paint?.personal_workspace.presentation ?? dashboardPresentation
  const head = [
    `<title>${escapeHtml(title)}</title>`,
    '<meta name="robots" content="noindex, nofollow">',
    // The scripts of the screens the page opens on download beside the app's own (a screen with no code of its own draws as Today does). They come
    // before the page's CSS, so the browser finds every one of them in the page's first bytes.
    ...(homes ? [] : screenScripts.map(src => `<link rel="preload" as="script" href="${src}">`)),
    // The app asks for a picture once it has drawn its row; these arrive beside its scripts, so the row draws with its picture.
    ...layoutArt(document).map(src => `<link rel="preload" as="image" href="${src}">`),
    ...expo.font_preloads.map(src => `<link rel="preload" as="font" type="font/woff2" href="${src}" crossorigin>`),
    ...conversationScripts.map(src => `<link rel="preload" as="script" href="${src}" fetchpriority="low">`),
    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="Blawby">',
    // The page's CSS holds each mode's colours, the shell's arrangement for the width and the fonts. The body has no margin from the start, as React
    // Native Web's reset leaves it once the scripts run, so nothing moves then. Text is drawn with grayscale smoothing, as on every other Blawby page.
    `<style id="${DASHBOARD_INK_STYLE}">${dashboardInkCss(presentation)}</style>`,
    `<style>body{margin:0;font-family:${dashboardFontFamily};-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}button,input,textarea,select,option{font-family:inherit}${dashboardWidthCss}${dashboardNavCss}${expo.fonts}</style>`,
    '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/platform/blawby-180.png">',
  ].join('')
  // Expo's web runtime recognizes chunks registered by script tags. On All Homes, register the
  // opening route and grid after Metro's bootstrap and before its entry tries to import them.
  const openingScripts = homes ? screenScripts.map(src => `<script src="${src}" defer></script>`).join('') : ''
  const initial = expo.beforeEntry + openingScripts + expo.fromEntry
  let html = initial
    .replace('<html lang="en">', `<html lang="${locale}">`)
    .replace(/<title>[^<]*<\/title>/, () => head)
    // The mode the reader chose, on the root before anything is drawn: the head's last element, alone, so a browser that refuses storage stops
    // only this script.
    .replace('</head>', () => `<script>${dashboardThemeScript}</script></head>`)
    .replace('</body>', () => `<script type="application/json" id="${DASHBOARD_PAYLOAD_ELEMENT}">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script>${entryScript}</body>`)
  if (status === 200 && !unavailable && 'paint' in answer && screenTitle) {
    const workspace = answer.context?.organization.workspace ?? answer.paint.personal_workspace
    const idleScripts = homes
      ? [...new Set([
        ...expo.screens.catalog!, ...expo.routes['[...path]']!,
        ...expo.screens.today!, ...expo.routes.messages!,
      ])].filter(src => !screenScripts.includes(src) && !expo.bootstrap.includes(src) && !conversationScripts.includes(src))
      : []
    html = writeDashboardStaticFrame(html, workspace, levels, document,
      { unread: dashboardInitialUnread(payload), todayWork: answer.context?.workspaces.find(({ id }) => id === answer.context!.organization.id)?.has_today_work }, answer.paint.account, payload.app_words, url, idleScripts, expo.entry)
  } else html = dashboardNavSymbols(html)
  return new Response(html, {
    status,
    headers,
  })
}
