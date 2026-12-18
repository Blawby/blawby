import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationMessage, groupConversationEntries } from '../../server/domain/conversation-history-data'

const message = (id: string, sequence: number, sentAt: string) => conversationMessage({
  id, sequence, authorUserId: null, authorKind: 'guest', side: 'guest', author: 'Guest', automatic: false, sentAt, body: id, attachments: [],
})

test('each day heads a page once: a message Airbnb stamped on an earlier day than the one above it stays under that day', () => {
  const rows = groupConversationEntries([
    message('reply', 1, '2026-12-17T16:00:00.000Z'),
    // Airbnb's time for the message, a day before the reply it arrived after.
    message('late', 2, '2026-12-16T18:00:00.000Z'),
    message('next', 3, '2026-12-18T16:00:00.000Z'),
  ], 'America/Denver', new Date('2026-12-30T00:00:00.000Z'))
  assert.deepEqual(rows.map(row => row.id), ['day:2026-12-17', 'reply', 'late', 'day:2026-12-18', 'next'])
})
