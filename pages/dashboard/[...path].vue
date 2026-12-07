<template>
  <div>
    <!-- Vue owns the container. React owns its children, including the server's markup, which stays inert until the browser host has hydrated it. -->
    <div ref="surface" v-initial-markup="markup" inert data-expo-surface class="dashboard-shell" />
    <ClientOnly>
      <ExpoDashboardHost v-if="surface" :mount-target="surface" :url="url" :levels="levels" :first="initial" />
    </ClientOnly>
  </div>
</template>

<script setup lang="ts">
import type { Directive } from 'vue'
import { z } from 'zod'
import type { ShellProps } from '@blawby/dashboard/web'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import { paneModes, resolveDashboardLevels, type DashboardLevel } from '~/shared/dashboard-route'
import { catalogScreenDocumentSchema } from '~/shared/catalog-screen'
import { layoutDocumentSchema } from '~/shared/dashboard-layout'
import { todayScreenResponseSchema } from '~/shared/today-screen'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { getErrorIllustration, getErrorMessage } from '~/utils/errors'
import type { WorkspaceDescription } from '~/utils/workspace-description'

/**
 * Every dashboard URL. The shared route tables resolve it to its panes and the Expo dashboard draws them with the workspace's tabs, on the web as in
 * the apps; this page is the web host: it reads what the server can for the first paint, and hands the browser's session, router and device to the shell.
 */
definePageMeta({
  layout: 'dashboard',
  // One shell for every URL: a navigation changes what it is given, not the page.
  key: 'dashboard',
  middleware: [async (to, from) => {
    const [, , scope, ...rest] = to.path.replace(/\/+$/, '').split('/')
    const panel = rest.join('/')
    const slug = dashboardOrganizationSlug(to.path)
    // Stripe returns to Payments; the payout method is where its outcome is shown.
    if (slug && panel === 'payments' && to.query.stripe_connect === 'returned') return { path: `/dashboard/${scope}/payments/payout-method`, query: to.query, hash: to.hash, replace: true }
    const preference = slug && /^website\/(status|domains|localization|currency)(\/.*)?$/.exec(panel)
    if (preference) return { path: `/dashboard/${scope}/website/preferences/${preference[1]}${preference[2] ?? ''}`, query: to.query, hash: to.hash }
    // A navigation into a business completes once its context has answered: the screen being left stays up, and nothing of the new one is drawn
    // with the last business's context or none. A failed read still completes it; the shell says why.
    let organizationId: string | undefined
    if (slug) {
      const context = useDashboardContext({ orgSlug: slug })
      // Entering a business reads its context afresh; moving within it keeps what is held.
      const entering = import.meta.client && dashboardOrganizationSlug(from.path) !== slug && !useNuxtApp().isHydrating && context.status.value !== 'pending'
      if (entering) await context.refresh()
      else await context
      organizationId = context.data.value?.organization.id
      // A transaction is a record the business already has a screen for: the visit it paid for, or the purchase itself.
      const payment = /^earnings\/transactions\/([^/]+)$/.exec(panel)
      if (payment) {
        const destination = await dashboardFetch('/api/dashboard/payments', { orgSlug: slug }, {
          query: { view: 'destination', payment_id: decodeURIComponent(payment[1]!) },
          validate: (value: unknown): value is { to: string } => isRecord(value) && typeof value.to === 'string',
        })
        const record = new URL(destination.to, 'https://dashboard.local')
        return { path: record.pathname, query: Object.fromEntries(record.searchParams), hash: record.hash, replace: true }
      }
    }
    // The product editor is addressed by the business id; without a context the shell reports that, not a missing page.
    if (!resolveDashboardLevels(to.fullPath.split('#')[0]!, organizationId ?? 'unread').length) return abortNavigation(createError({ statusCode: 404, statusMessage: `Page not found: ${to.path}`, fatal: true }))
  }],
})

/** What the server read for the first paint, as the browser receives it. */
interface FirstPaint { url: string; account: { name: string; image: string | null }; personal_workspace: WorkspaceDescription; documents: Record<string, unknown> }
type FirstShell = Pick<ShellProps, 'url' | 'levels' | 'workspace' | 'personal' | 'scopeKnown' | 'account' | 'unread' | 'initialDocuments'>
  & { failure?: Omit<NonNullable<ShellProps['failure']>, 'retry'> }
interface DocumentProvider {
  account(): Promise<{ name: string; email: string; image: string | null }>
  personalWorkspace(): WorkspaceDescription
  accountScreen(path: string): Promise<unknown> | undefined
  today(slug: string): Promise<unknown>
  catalog(slug: string, query: Record<string, string>): Promise<{ document: unknown }>
  calendar(path: string): Promise<unknown>
}

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const origin = useRequestURL().origin
const event = useRequestEvent()
const dashboard = useDashboardOrganization()
const surface = useTemplateRef<HTMLElement>('surface')
const vInitialMarkup: Directive<HTMLElement, string> = { getSSRProps: ({ value }) => ({ innerHTML: value }) }
const address = () => route.fullPath.split('#')[0]!
const resolve = (url: string) => dashboardOrganizationSlug(url.split('?')[0]!) && !dashboard.state.value ? [] : resolveDashboardLevels(url, dashboard.organizationId.value ?? undefined)

// A provider's checkout returns with its outcome in the query. Its screen keeps reading the URL it arrived at while the address is cleaned of the outcome.
const OUTCOME = ['success', 'plan', 'canceled', 'checkout']
const arrival = resolve(address()).find(level => level.checkoutReturn && OUTCOME.some(key => key in route.query))
const arrivalQuery = { ...route.query }
const url = computed(address)
const levels = computed(() => resolve(url.value).map(level => level.checkoutReturn && arrival?.path === level.path ? arrival : level))
if (arrival) {
  const analytics = useAnalytics()
  onMounted(async () => {
    const id = dashboard.organizationId.value
    if (arrivalQuery.success === 'true' && id) analytics.trackSubscriptionCheckoutSuccess(id, typeof arrivalQuery.plan === 'string' ? arrivalQuery.plan : undefined)
    await router.replace({ query: Object.fromEntries(Object.entries(route.query).filter(([key]) => !OUTCOME.includes(key))) })
  })
}

useSeoMeta({
  title: () => {
    const title = levels.value.at(-1)?.title
    return title?.startsWith('cms.') ? t(title) : title
  },
  robots: 'noindex, nofollow',
})

/**
 * One level's document, where this request reads it (server/middleware/dashboard-document-provider.ts): the account screens, Today and the catalog
 * documents and the calendar's month and day. Every other document is read by the browser.
 */
async function readLevel(provider: DocumentProvider, level: DashboardLevel): Promise<unknown> {
  if (level.screen !== 'today' && level.screen !== 'layout' && level.screen !== 'catalog' && level.screen !== 'business_calendar') return undefined
  const target = new URL(level.documentPath, origin)
  const query = Object.fromEntries(target.searchParams)
  let value: unknown
  if (target.pathname === '/api/account/screen') value = Object.keys(query).every(key => key === 'path') ? await provider.accountScreen(query.path!) : undefined
  else if (level.org === null) return undefined
  else if (target.pathname === '/api/dashboard/today') value = await provider.today(level.org)
  else if (target.pathname === '/api/dashboard/catalog') value = (await provider.catalog(level.org, query)).document
  else if (target.pathname === '/api/dashboard/bookings/calendar' && query.view === 'screen' && Object.keys(query).every(key => key === 'view' || key === 'path')) value = await provider.calendar(query.path!)
  if (value === undefined) return undefined
  if (level.screen === 'catalog' || level.screen === 'business_calendar') return catalogScreenDocumentSchema.parse(value)
  return (level.screen === 'today' ? todayScreenResponseSchema : layoutDocumentSchema).extend({ session_id: z.string().min(1) }).parse(value)
}

// The first paint is this request's: the reader, their workspace and the document of each pane on screen, read beside the context in the request that
// renders them. A later navigation reads through the browser host and its current session.
const { data: paint, error } = await useAsyncData('dashboard:first-paint', async (): Promise<FirstPaint | null> => {
  if (!import.meta.server) return null
  const provider = event?.context.dashboardDocumentProvider as DocumentProvider | undefined
  if (!provider) throw createError({ statusCode: 500, statusMessage: 'The dashboard was requested outside its documents' })
  const panes = levels.value.filter(level => level.screen !== 'form')
  const modes = paneModes(panes, false)
  const shown = panes.filter((_, at) => modes[at] !== 'yield')
  const [account, ...documents] = await Promise.all([provider.account(), ...shown.map(level => readLevel(provider, level))])
  return {
    url: url.value, account: { name: account.name || account.email, image: account.image }, personal_workspace: provider.personalWorkspace(),
    documents: Object.fromEntries(shown.flatMap((level, at) => documents[at] === undefined ? [] : [[level.documentPath, documents[at]]])),
  }
}, { getCachedData: (key, app) => app.isHydrating ? app.payload.data[key] : undefined })
// A document the server refuses fails the page with that status.
if (error.value) throw error.value

function firstShell(first: FirstPaint): FirstShell {
  const context = dashboard.state.value
  const slug = dashboardOrganizationSlug(first.url.split('?')[0]!)
  const failed = slug && !context ? dashboard.error.value : null
  return {
    url: first.url, levels: levels.value, workspace: context?.organization.workspace ?? first.personal_workspace, personal: !slug,
    // Which workspace an account screen is opened from is the session's to say, and the browser holds the session.
    scopeKnown: Boolean(context), account: first.account, unread: context?.has_unread ?? false, initialDocuments: first.documents,
    ...failed && { failure: {
      title: t('cms.dashboard_context_could_not_be_loaded'), message: getErrorMessage(failed, t('cms.dashboard_context_request_failed')),
      image: getErrorIllustration(failed), retry_label: t('cms.try_again'),
    } },
  }
}
const initial = paint.value ? firstShell(paint.value) : undefined
let markup = ''
if (import.meta.server && initial) {
  const { renderShell } = await import('@blawby/dashboard/ssr')
  const { html, sheet } = renderShell({ ...initial, failure: initial.failure && { ...initial.failure, retry() {} } }, origin)
  markup = html
  useHead({ style: [sheet] })
}
</script>
