import { z } from 'zod'
import { layoutScreenSchema, type DashboardLayoutNode, type DashboardLayoutAction, type LayoutScreen, type ExpectedFields } from '~/shared/dashboard-layout'
import type { DashboardDocumentReference } from '~/shared/dashboard-presentation'

const envelope = z.object({ screen: layoutScreenSchema, has_unread: z.boolean().optional() })
type Page = z.infer<typeof envelope>
type Append = Extract<DashboardLayoutAction, { kind: 'append' }>
type Submit = Extract<DashboardLayoutAction, { kind: 'submit' }>

function matchesFields(value: unknown, expected: ExpectedFields): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  return Object.entries(expected).every(([key, field]) => Object.hasOwn(value, key) &&
    (typeof field === 'object' ? matchesFields(value[key], field) : value[key] === field))
}

export function submitDashboardAction(action: Submit, organizationId: string | null) {
  const url = new URL(action.endpoint, 'https://blawby.invalid')
  if (url.origin !== 'https://blawby.invalid' || !url.pathname.startsWith('/api/') || url.hash || action.endpoint.includes('\\')) {
    throw new Error('Invalid dashboard action endpoint')
  }
  const [, , scope, id] = url.pathname.split('/')
  if (scope === 'organizations' && (!organizationId || id !== encodeURIComponent(organizationId))) {
    throw new Error('This action belongs to another workspace')
  }
  return applicationFetch(action.endpoint, { method: action.method, body: action.body,
    validate: (value): value is Record<string, unknown> => matchesFields(value, action.expect),
  })
}

function findNode(root: DashboardLayoutNode, id: string): DashboardLayoutNode | undefined {
  if (root.id === id) return root
  for (const child of root.children ?? []) {
    const match = findNode(child, id)
    if (match) return match
  }
}

function nextPage(root: DashboardLayoutNode): Append | undefined {
  if (root.action?.kind === 'append') return root.action
  for (const child of root.children ?? []) {
    const action = nextPage(child)
    if (action) return action
  }
}

function replaceNode(node: DashboardLayoutNode, id: string, replacement?: DashboardLayoutNode): DashboardLayoutNode {
  if (!node.children) return node
  return { ...node, children: node.children.flatMap(child => child.id === id ? (replacement ? [replacement] : []) : [replaceNode(child, id, replacement)]) }
}

function appendPage(first: Page, next: Page, action: Append): Page {
  const body = first.screen.layout.body
  const list = findNode(body, action.list_id)
  const following = next.screen.layout.body
  const extra = findNode(following, action.list_id)
  if (!list?.children || !extra?.children) throw new Error('The server returned an incomplete list page')
  const ids = new Set(list.children.map(child => child.id))
  if (extra.children.some(child => ids.has(child.id))) throw new Error('The list changed while loading. Refresh to read its current order.')
  const combined = replaceNode(body, action.list_id, { ...list, children: [...list.children, ...extra.children] })
  return { ...next, screen: { ...first.screen, layout: { ...first.screen.layout, body: replaceNode(combined, action.control_id, findNode(following, action.control_id)) } } }
}

export function useDashboardLayoutScreen(reference: ComputedRef<DashboardDocumentReference>, viewer: ComputedRef<string | undefined>) {
  const locale = useNuxtApp().$appLocale
  const key = computed(() => JSON.stringify(['dashboard-layout', locale.value, viewer.value, reference.value.endpoint]))
  const { organizationId } = useDashboardOrganization()
  const window = { key: key.value, pages: 1 }
  const actionError = shallowRef<unknown>()
  const busy = ref(false)
  let generation = 0
  let paging: AbortController | undefined

  function read(ref: DashboardDocumentReference, signal: AbortSignal) {
    if (ref.kind !== 'layout') throw new Error('Invalid screen document reference')
    return applicationFetch<Page>(ref.endpoint, { signal, validate: (value): value is Page => envelope.safeParse(value).success })
  }

  const result = useAsyncData(key, async (_app, { signal }) => {
    generation++
    paging?.abort()
    const scope = key.value
    if (window.key !== scope) { window.key = scope; window.pages = 1 }
    let page = await read(reference.value, signal)
    let count = 1
    while (count < window.pages) {
      const next = nextPage(page.screen.layout.body)
      if (!next) break
      page = appendPage(page, await read(next.document, signal), next)
      count++
    }
    if (signal.aborted || scope !== key.value) throw new DOMException('Screen changed', 'AbortError')
    window.pages = count
    return { ...page, scope }
  })
  watch(key, () => { actionError.value = undefined; generation++; paging?.abort() }, { flush: 'sync' })
  onScopeDispose(() => { generation++; paging?.abort() })

  async function perform(action: Append | Submit) {
    const first = result.data.value
    if (busy.value || !first || first.scope !== key.value) return
    busy.value = true
    actionError.value = undefined
    const scope = key.value
    const version = generation
    try {
      if (action.kind === 'submit') {
        await submitDashboardAction(action, organizationId.value)
        if (scope === key.value) await result.refresh()
      } else {
        if (result.pending.value) return
        paging = new AbortController()
        const page = await read(action.document, paging.signal)
        if (scope !== key.value || version !== generation) return
        result.data.value = { ...appendPage(first, page, action), scope }
        window.pages++
      }
    } catch (error) {
      if (scope === key.value && !(error instanceof DOMException && error.name === 'AbortError')) actionError.value = error
    } finally {
      busy.value = false
    }
  }

  function clear() {
    generation++
    paging?.abort()
    window.pages = 1
    result.clear()
  }
  const current = computed(() => result.data.value?.scope === key.value ? result.data.value : undefined)
  const screen = computed<LayoutScreen | undefined>(() => current.value?.screen)
  return { result, screen, current, perform, clear, actionError }
}
