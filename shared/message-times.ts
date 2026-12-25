import { dateTimeFormat, dateTimeParts } from '../utils/timezone.ts'
import type { ConversationEntry, ConversationMessage } from './messages-contract.ts'

/** When messages were sent, as a reader reads it: the server says it in the home's zone, the dashboard in the reader's own. */
export type MessageDayWords = { today: string; yesterday: string }

/** The clock, days and list times of messages in one zone, counted from one `now`. */
export function messageTimes(timeZone: string, now: Date, locale: string, words: MessageDayWords) {
  // Numeric date keys remain Gregorian ASCII independently of presentation language.
  const keyFormat = dateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const date = (at: Date) => {
    const values = Object.fromEntries(dateTimeParts(keyFormat, at).map(part => [part.type, part.value]))
    return { year: Number(values.year), key: `${values.year}-${values.month}-${values.day}` }
  }
  const today = date(now)
  const time = (at: Date) => dateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(at)
  /** A day before today; undefined for today itself. */
  const earlier = (at: Date, weekday: 'short' | 'long') => {
    const day = date(at)
    const days = Math.round((Date.parse(`${today.key}T00:00:00Z`) - Date.parse(`${day.key}T00:00:00Z`)) / 86_400_000)
    if (days <= 0) return undefined
    if (days === 1) return words.yesterday
    if (days < 7) return dateTimeFormat(locale, { timeZone, weekday }).format(at)
    return dateTimeFormat(locale, { calendar: 'gregory', timeZone, month: 'short', day: 'numeric', ...(day.year !== today.year ? { year: 'numeric' } : {}) }).format(at)
  }
  return {
    time,
    /** The list row's time: "2:33 PM", "Yesterday", "Mon", "Nov 2", "Nov 2, 2025". */
    list: (at: Date) => earlier(at, 'short') ?? time(at),
    /** The heading a day's messages sit under. */
    day: (at: Date): Extract<ConversationEntry, { type: 'day' }> => ({ type: 'day', id: `day:${date(at).key}`, label: earlier(at, 'long') ?? words.today }),
  }
}

/** A conversation's entries under the days they were sent on; the first message of a run carries its time, the rest none. */
export function groupConversationEntries(entries: readonly ConversationEntry[], times: ReturnType<typeof messageTimes>): ConversationEntry[] {
  const rows: ConversationEntry[] = []
  let day: string | undefined
  let previous: ConversationMessage | undefined
  for (const entry of entries) {
    if (entry.type === 'day') continue
    const at = new Date(entry.sent_at)
    const heading = times.day(at)
    // Entries run in the order they arrived; one Airbnb stamped on an earlier day stays under the day above it, so each day heads once.
    if (day === undefined || heading.id > day) {
      rows.push(heading)
      day = heading.id
      previous = undefined
    }
    if (entry.type !== 'message') {
      previous = undefined
      rows.push(entry)
      continue
    }
    const sameSender = previous?.author === entry.author && previous.author_user_id === entry.author_user_id && previous.side === entry.side
    // A submitted checklist keeps its own time, said once by the server in the home's zone: its photos were taken then, on the clock its Done reads.
    // A reader's regrouping in another zone leaves it as the server said it.
    rows.push(entry.checklist ? { ...entry, time: entry.time ?? times.time(at) } : { ...entry, time: sameSender && previous && !previous.automatic && !entry.automatic ? null : times.time(at) })
    previous = entry
  }
  return rows
}
