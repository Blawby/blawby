import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inboxScreen } from '../../server/utils/inbox-screen.ts'
import type { DashboardLayoutNode } from '../../shared/dashboard-layout.ts'
import type { InboxRow } from '../../server/domain/guest-threads/types.ts'

const row = (id: string, kind: InboxRow['kind'], title: string): InboxRow => ({
  id, kind, title, avatar_initial: title[0]!, image_url: null, channel: 'direct', home: 'Harbour Loft', when: 'Oct 16 – Oct 23',
  preview: 'See you soon', preview_from: 'Ana', preview_notice: false, time: '2:33 PM', sent_at: '2026-10-14T07:33:00.000Z', unread: false, markable: true,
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
  const texts = (node: DashboardLayoutNode): string[] => 'text' in node && typeof node.text === 'string' ? [node.text] : 'local_timestamp' in node && node.local_timestamp ? [node.local_timestamp.at] : []
  const parent = (node: DashboardLayoutNode): DashboardLayoutNode | undefined => {
    const children = 'children' in node && node.children ? node.children : []
    if (children.includes(dates)) return node
    for (const child of children) { const found = parent(child); if (found) return found }
  }
  return (parent(column)!.children as DashboardLayoutNode[])
    .filter(node => /^inbox-(dates|name|preview|when):/.test(node.id))
    .map(node => 'children' in node && node.children ? node.children.flatMap(child => 'children' in child && child.children ? child.children.flatMap(texts) : texts(child)) : texts(node))
}

// Airbnb's order: the home and dates with the time, the title, then the preview. Blawby's own notice is not headed by its sender.
test('every conversation kind shows its home, dates and recency, then its title, then the preview', () => {
  const notice = { ...row('n', 'team', 'Turnover'), preview: 'Cancelled', preview_from: 'Blawby', preview_notice: true }
  const page = { threads: [row('g', 'guest', 'Ana Silva'), row('t', 'team', 'Turnover'), row('s', 'support', 'Airbnb Support'), notice], pagination: { limit: 40, offset: 0, has_more: false, next_offset: null }, has_unread: false }
  const body = inboxScreen({ slug: 'fixture', vertical: 'lodging', filter: 'guests' }, {}, page, 'en').layout.body
  assert.deepEqual(lines(body, 'g'), [['Harbour Loft', '· Oct 16 – Oct 23', '2026-10-14T07:33:00.000Z'], ['Ana Silva'], ['Ana: See you soon']])
  assert.deepEqual(lines(body, 't'), [['Harbour Loft', '· Oct 16 – Oct 23', '2026-10-14T07:33:00.000Z'], ['Turnover'], ['Ana: See you soon']])
  assert.deepEqual(lines(body, 's'), [['Harbour Loft', '· Oct 16 – Oct 23', '2026-10-14T07:33:00.000Z'], ['Airbnb Support'], ['Ana: See you soon']])
  assert.deepEqual(lines(body, 'n'), [['Harbour Loft', '· Oct 16 – Oct 23', '2026-10-14T07:33:00.000Z'], ['Turnover'], ['Cancelled']])
  assert.equal(find(body, 'inbox-initial-text:s')?.text, 'A')
  // The home's name gives way at a phone's width; the dates and the time never do.
  const styles = inboxScreen({ slug: 'fixture', vertical: 'lodging', filter: 'guests' }, {}, page, 'en').layout.styles
  const shrinks = (id: string) => { const { grow, shrink } = styles[find(body, id)!.style!]!; return { grow, shrink } }
  assert.deepEqual([shrinks('inbox-home:g'), shrinks('inbox-when:g'), shrinks('inbox-time:g')], [{ grow: undefined, shrink: true }, { grow: false, shrink: undefined }, { grow: false, shrink: undefined }])
  const reordered = inboxScreen({ slug: 'fixture', vertical: 'lodging', filter: 'guests' }, {}, {
    ...page, threads: [page.threads[0]!, { ...page.threads[1]!, owed: 'Needs a reply' }, ...page.threads.slice(2)],
  }, 'en')
  const priority = find(reordered.layout.body, 'inbox-open:t')?.action
  assert.ok(priority?.kind === 'route')
  assert.deepEqual(reordered.read_ahead, [priority.to])
  assert.equal(reordered.auto_open, priority.to)
})

test('a chosen filter with no conversations says so for that filter, not the empty-inbox copy', () => {
  const page = { threads: [], pagination: { limit: 40, offset: 0, has_more: false, next_offset: null }, has_unread: false }
  const empty = (values: Record<string, string>) => {
    const body = inboxScreen({ slug: 'fixture', vertical: 'lodging', filter: 'guests' }, values, page, 'en').layout.body
    return ['inbox-empty-title', 'inbox-empty-detail'].map(id => { const node = find(body, id); return node && 'text' in node ? node.text : undefined })
  }
  assert.deepEqual(empty({ unread: '1' }), ['No unread messages', 'You’re all caught up.'])
  assert.deepEqual(empty({ kind: 'team' }), ['No conversations in Team', undefined])
  assert.deepEqual(empty({ kind: 'jobs' }), ['No conversations in Jobs', undefined])
  assert.deepEqual(empty({ mailbox: 'blocked' }), ['No blocked guests', 'Guests you block appear here until you unblock them.'])
  assert.deepEqual(empty({ mailbox: 'past' }), ['No conversations yet.', 'Conversations move here when you archive them or 30 days after they go quiet.'])
  assert.deepEqual(empty({}), ['No conversations yet.', 'When a guest writes, the conversation appears here.'])
})

test('an Airbnb Support row is Airbnb’s logo alone; a guest keeps the listing photo and corner mark', () => {
  const threads: InboxRow[] = [
    { ...row('a', 'support', 'Airbnb Support'), channel: 'airbnb' },
    { ...row('g', 'guest', 'Ana Silva'), channel: 'airbnb', image_url: 'https://media.example/home.webp' },
    row('h', 'support', 'Ana Silva'),
  ]
  const body = inboxScreen({ slug: 'fixture', vertical: 'lodging', filter: 'guests' }, {}, { threads, pagination: { limit: 40, offset: 0, has_more: false, next_offset: null }, has_unread: false }, 'en').layout.body
  const picture = (id: string) => { const node = find(body, id); return node?.kind === 'image' ? [node.url, node.accessibility_label] : node }
  assert.deepEqual(picture('inbox-photo:a'), ['/images/channels/airbnb.png', 'Airbnb Support'])
  assert.deepEqual([picture('inbox-channel-mark:a'), find(body, 'inbox-channel:a')], [undefined, undefined])
  assert.deepEqual(picture('inbox-photo:g'), ['https://media.example/home.webp', 'Harbour Loft'])
  assert.deepEqual(picture('inbox-channel-mark:g'), ['/images/channels/airbnb.png', 'Airbnb'])
  // A case sent from Blawby's help page is its sender's: their initial, under Blawby's mark.
  assert.equal(picture('inbox-photo:h'), undefined)
  assert.deepEqual(picture('inbox-channel-mark:h'), ['/images/channels/direct.png', 'Direct'])
})
