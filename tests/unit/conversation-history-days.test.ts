import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationMessage } from '../../server/domain/conversation-history-data'
import { groupConversationEntries, messageTimes } from '../../shared/message-times'

const words = { today: 'Today', yesterday: 'Yesterday' }
const message = (id: string, sequence: number, sentAt: string) => conversationMessage({
  id, sequence, authorUserId: null, authorKind: 'guest', side: 'guest', author: 'Guest', automatic: false, sentAt, body: id, attachments: [],
})

test('each day heads a page once: a message Airbnb stamped on an earlier day than the one above it stays under that day', () => {
  const rows = groupConversationEntries([
    message('reply', 1, '2026-12-17T16:00:00.000Z'),
    // Airbnb's time for the message, a day before the reply it arrived after.
    message('late', 2, '2026-12-16T18:00:00.000Z'),
    message('next', 3, '2026-12-18T16:00:00.000Z'),
  ], messageTimes('America/Denver', new Date('2026-12-30T00:00:00.000Z'), 'en', words))
  assert.deepEqual(rows.map(row => row.id), ['day:2026-12-17', 'reply', 'late', 'day:2026-12-18', 'next'])
})

test('a page read in the home’s zone is grouped again under the days and times of the reader’s', () => {
  const now = new Date('2026-12-18T20:00:00.000Z')
  const home = groupConversationEntries([message('late', 1, '2026-12-18T05:15:00.000Z'), message('early', 2, '2026-12-18T07:15:00.000Z')], messageTimes('Asia/Tokyo', now, 'en', words))
  const drawn = (zone: string) => groupConversationEntries(home, messageTimes(zone, now, 'en', words)).map(row => row.type === 'day' ? row.label : row.type === 'message' ? row.time : null)
  assert.deepEqual(drawn('America/Denver'), ['Yesterday', '10:15 PM', 'Today', '12:15 AM'])
  assert.deepEqual(drawn('Asia/Tokyo'), ['Yesterday', '2:15 PM', null])
  assert.deepEqual(['America/Denver', 'Asia/Tokyo'].map(zone => messageTimes(zone, now, 'en', words).list(new Date('2026-12-18T07:15:00.000Z'))), ['12:15 AM', 'Yesterday'])
})
