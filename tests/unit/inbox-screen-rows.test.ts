import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inboxScreen } from '../../server/utils/inbox-screen.ts'
import type { DashboardLayoutNode } from '../../shared/dashboard-layout.ts'
import type { InboxRow } from '../../server/domain/guest-threads/types.ts'

const row = (id: string, kind: InboxRow['kind'], title: string): InboxRow => ({
  id, kind, title, avatar_initial: title[0]!, image_url: null, channel: 'direct', home: 'Harbour Loft', when: 'Oct 16 – 23',
  preview: 'See you soon', preview_from: 'Ana', time: '2:33 PM', unread: false,
})

function find(node: DashboardLayoutNode, id: string): DashboardLayoutNode | undefined {
  if (node.id === id) return node
  for (const child of 'children' in node && node.children ? node.children : []) {
    const found = find(child, id)
    if (found) return found
  }
}

/** The texts of a row's lines, in the order they are drawn: a line of several is the texts across it. */
function lines(body: DashboardLayoutNode, id: string) {
  const dates = find(body, 'inbox-dates:' + id)!
  const column = find(body, 'inbox-summary:' + id) ?? body
  const texts = (node: DashboardLayoutNode): string[] => 'text' in node && typeof node.text === 'string' ? [node.text] : []
  const parent = (node: DashboardLayoutNode): DashboardLayoutNode | undefined => {
    const children = 'children' in node && node.children ? node.children : []
    if (children.includes(dates)) return node
    for (const child of children) { const found = parent(child); if (found) return found }
  }
  return (parent(column)!.children as DashboardLayoutNode[])
    .filter(node => /^inbox-(dates|name|preview|when):/.test(node.id))
    .map(node => 'children' in node && node.children ? node.children.flatMap(texts) : texts(node))
}

test('every conversation kind shows its title and recency, preview, then home and dates', () => {
  const page = { threads: [row('g', 'guest', 'Ana Silva'), row('t', 'team', 'Turnover'), row('s', 'support', 'Airbnb Support')], pagination: { limit: 40, offset: 0, has_more: false, next_offset: null }, has_unread: false }
  const body = inboxScreen({ slug: 'fixture', vertical: 'lodging', hosts_stays: true }, {}, page, 'en').layout.body
  assert.deepEqual(lines(body, 'g'), [['Ana Silva', '2:33 PM'], ['Ana: See you soon'], ['Harbour Loft · Oct 16 – 23']])
  assert.deepEqual(lines(body, 't'), [['Turnover', '2:33 PM'], ['Ana: See you soon'], ['Harbour Loft · Oct 16 – 23']])
  assert.deepEqual(lines(body, 's'), [['Airbnb Support', '2:33 PM'], ['Ana: See you soon'], ['Harbour Loft · Oct 16 – 23']])
  assert.equal(find(body, 'inbox-initial-text:s')?.text, 'A')
})

test('a chosen filter with no conversations says so for that filter, not the empty-inbox copy', () => {
  const page = { threads: [], pagination: { limit: 40, offset: 0, has_more: false, next_offset: null }, has_unread: false }
  const empty = (values: Record<string, string>) => {
    const body = inboxScreen({ slug: 'fixture', vertical: 'lodging', hosts_stays: true }, values, page, 'en').layout.body
    return ['inbox-empty-title', 'inbox-empty-detail'].map(id => { const node = find(body, id); return node && 'text' in node ? node.text : undefined })
  }
  assert.deepEqual(empty({ starred: '1' }), ['No starred messages', 'Star a conversation from its details to find it here.'])
  assert.deepEqual(empty({ unread: '1' }), ['No unread messages', 'You’re all caught up.'])
  assert.deepEqual(empty({ kind: 'team' }), ['No conversations in Team', undefined])
  assert.deepEqual(empty({}), ['No conversations yet.', 'When a guest writes, the conversation appears here.'])
})
