import type { DashboardLayoutAction, DashboardLayoutNode, ExpectedFields, LayoutDocument } from '../../../shared/dashboard-layout'

type Append = Extract<DashboardLayoutAction, { kind: 'append' }>

/** Whether a submit's response carries every field its action expects. */
export function matchesExpectedFields(value: unknown, expected: ExpectedFields): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(expected).every(([key, field]) => Object.hasOwn(value, key) &&
    (typeof field === 'object' ? matchesExpectedFields((value as Record<string, unknown>)[key], field) : (value as Record<string, unknown>)[key] === field))
}

export function findLayoutNode(root: DashboardLayoutNode, matches: (node: DashboardLayoutNode) => boolean): DashboardLayoutNode | undefined {
  if (matches(root)) return root
  for (const child of root.children ?? []) {
    const match = findLayoutNode(child, matches)
    if (match) return match
  }
}

/** The list's next page, when the screen offers one. */
export function nextLayoutPage(root: DashboardLayoutNode): Append | undefined {
  if (root.action?.kind === 'append') return root.action
  for (const child of root.children ?? []) {
    const action = nextLayoutPage(child)
    if (action) return action
  }
}

function replaceNode(node: DashboardLayoutNode, id: string, replacement?: DashboardLayoutNode): DashboardLayoutNode {
  if (!node.children) return node
  return { ...node, children: node.children.flatMap(child => child.id === id ? (replacement ? [replacement] : []) : [replaceNode(child, id, replacement)]) }
}

/** The first page with the next page's rows appended to its list and its paging control replaced. */
export function appendLayoutPage(first: LayoutDocument, next: LayoutDocument, action: Append): LayoutDocument {
  const body = first.screen.layout.body
  const list = findLayoutNode(body, node => node.id === action.list_id)
  const following = next.screen.layout.body
  const extra = findLayoutNode(following, node => node.id === action.list_id)
  if (!list?.children || !extra?.children) throw new Error('The server returned an incomplete list page')
  // A row both pages hold stands where the later one has it: the open conversation, or one a new message moved down.
  const ids = new Set(extra.children.map(child => child.id))
  const merged = { ...list, children: [...list.children.filter(child => !ids.has(child.id)), ...extra.children] }
  const combined = body.id === action.list_id ? merged : replaceNode(body, action.list_id, merged)
  return { ...next, screen: { ...first.screen, layout: { ...first.screen.layout, body: replaceNode(combined, action.control_id, findLayoutNode(following, node => node.id === action.control_id)) } } }
}
