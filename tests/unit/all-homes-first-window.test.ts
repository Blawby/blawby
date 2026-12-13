import assert from 'node:assert/strict'
import test from 'node:test'

import { addLocalDays } from '../../shared/calendar-date.ts'
import { allHomesFirstReadRange, allHomesFirstWindow } from '../../shared/home-calendar-viewport.ts'
import { localDateAt } from '../../utils/timezone.ts'

// Between 17:00 and 24:00 UTC a UTC+7 business is already on the next day; a UTC−8 one is on UTC's date.
const evening = new Date('2026-12-13T22:20:00Z')
const days = 14

for (const timezone of ['Asia/Bangkok', 'America/Los_Angeles']) {
  test(`the All Homes first window holds the anchor and a day beyond the grid for a business in ${timezone}`, () => {
    const anchor = localDateAt(evening, timezone)
    const window = allHomesFirstWindow(evening, timezone, days)
    // The grid shows `days - 2` days from the anchor; the window holds them and the day past the grid's right edge.
    assert.ok(window.from <= anchor, `${window.from} starts after the anchor ${anchor}`)
    assert.ok(addLocalDays(anchor, days - 2) < window.to, `${window.to} ends at the grid's edge for the anchor ${anchor}`)
    const read = allHomesFirstReadRange(evening, days)
    assert.ok(read.from <= window.from && window.to <= read.to, `${JSON.stringify(window)} is outside the read ${JSON.stringify(read)}`)
  })
}
