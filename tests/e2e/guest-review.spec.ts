import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { bookingEditorPath } from '../../shared/messages-contract'
import { addLocalDays } from '../../shared/calendar-date'
import { seededTenant } from './seed/manifest'
import { localSql } from './test-env'
import { captureWholePage } from './helpers'
import { loginAs } from './helpers/auth'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { todayScreenResponseSchema } from '../../shared/today-screen'

test('an Airbnb reservation opens its guest review and displays a submitted review read-only', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const productId = tenant.products['cabin-63']!.id
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const now = new Date().toISOString().slice(0, 10)
  const ids: string[] = []
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
  const names = ['Priya Nair', 'Tom Becker']
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const todayPath = `/dashboard/${tenant.slug}`
    const today = async (expected: string[]) => {
      const measurements = []
      for (let sample = 0; sample < 5; sample++) {
        const response = await page.request.get('/api/dashboard/today', { params: { org: tenant.slug, document: 'true' } })
        expect(response.status()).toBe(200)
        const { screen } = todayScreenResponseSchema.parse(await response.json())
        const cards = screen.layout.body.children?.find(node => node.id === 'today-list:follow_up')?.children ?? []
        expect(cards.filter(card => card.id.startsWith('today-item:guest-review:')).map(card => card.id)).toEqual(expected)
        const headers = response.headers()
        expect(headers['x-d1-batch-count']).toBe('1')
        expect(headers['x-d1-round-trip-count']).toBe('1')
        const worker_ms = Number(headers['x-total-duration-ms']), d1_ms = Number(headers['x-d1-duration-ms'])
        expect(Number.isFinite(worker_ms) && Number.isFinite(d1_ms)).toBe(true)
        measurements.push({ worker_ms, d1_ms })
      }
      return measurements
    }
    const before = await today([])
    for (const [index, guest_name] of names.entries()) {
      const response = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
        product_id: productId, guest_name, adults: 1, children: 0, infants: 0, total_minor: 660_000,
        check_in_date: addLocalDays(now, -4 - index * 2), check_out_date: addLocalDays(now, -2 - index * 2),
        idempotency_key: crypto.randomUUID(),
      } })
      expect(response.status(), await response.text()).toBe(201)
      ids.push((await response.json()).booking.booking_id)
    }

    // Synthetic provider snapshots exercise the real document reads. The D1
    // integration test drives the write, including Channex's refusal.
    const property = 'guest-review-e2e'
    await localSql(baseURL!, `
      INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (${quote(tenant.organizationId)}, ${quote(productId)}, 'channex', '${property}', 'guest-review-room', 'guest-review-rate', 'complete', 1);
      ${ids.map((id, index) => {
        const providerId = `${property}-${index}`
        const accepted = index === 1 ? {
          scores: [{ category: 'respect_house_rules', rating: 5 }, { category: 'communication', rating: 4 }, { category: 'cleanliness', rating: 5 }],
          public_review: 'The cabin was left tidy.', private_review: 'Thanks for taking care of the cabin.',
          is_reviewee_recommended: true,
        } : null
        return `
          UPDATE bookings SET owner = 'channel', provider = 'channex', channel = 'airbnb', external_booking_id = '${providerId}', channel_booking_id = '${providerId}',
            channex_review_id = 'review-${providerId}', channex_review_property_id = '${property}', guest_review_expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+12 days'), guest_review = ${accepted ? quote(JSON.stringify(accepted)) : 'NULL'},
            guest_review_submitted_at = ${accepted ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : 'NULL'}
          WHERE id = ${quote(id)};
        `
      }).join('\n')}
    `)

    const todayCard = `today-item:guest-review:${ids[0]}`
    const after = await today([todayCard])
    await writeFile(testInfo.outputPath('stay-host-parity-guest-review-timing.json'), JSON.stringify({ before, after }, null, 2) + '\n')
    const filteredPath = `${todayPath}?category=follow_up`
    const panel = page.locator('#dashboard-panel-booking-guest-review')
    const back = panel.getByRole('link', { name: 'Back', exact: true })
    const reviewTitle = page.getByRole('heading', { name: `Leave ${names[0]} a review`, exact: true })
    const notification = page.getByTestId('notification-offer')
    await page.addLocatorHandler(notification, () => notification.getByTestId('notification-dismiss').click())
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 1440 })
      await page.goto(todayPath)
      await expect(page.getByTestId('today-section:follow_up')).toHaveText('You have 1 follow-up')
      const followUp = page.getByTestId(todayCard)
      await expect(followUp).toContainText(/days left/)
      await expect(followUp).toContainText(`Leave ${names[0]} a review`)
      await expect(followUp.getByText('Cabin 63', { exact: true })).toHaveCSS('font-family', 'Poppins')
      await expect(followUp.getByText('Priya checked out', { exact: true })).toHaveCSS('font-family', 'Jost')
      await followUp.scrollIntoViewIfNeeded()
      await captureWholePage(page, testInfo.outputPath(`stay-host-parity-guest-review-today-${width}.png`))
      await followUp.click()
      await expect(reviewTitle).toBeVisible()
      await expect(back).toHaveAttribute('href', todayPath)
      await back.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === todayPath)

      await page.getByTestId('today-section:follow_up:follow_up').click()
      await expect(page).toHaveURL(url => url.pathname + url.search === filteredPath)
      await expect(page.getByTestId('today-schedule').getByTestId(todayCard)).toBeVisible()
      await page.getByTestId('today-full-screen:cms.review').click()
      await expect(reviewTitle).toBeVisible()
      await expect(back).toHaveAttribute('href', filteredPath)
      await back.click()
      await expect(page).toHaveURL(url => url.pathname + url.search === filteredPath)
      await expect(page.getByTestId('today-schedule').getByTestId(todayCard)).toBeVisible()

      for (const [index, id] of ids.entries()) {
        const title = index === 0 ? `Leave ${names[index]} a review` : `Review sent for ${names[index]}`
        await page.goto(bookingEditorPath(tenant.slug, id))
        const reviewLink = page.getByRole('link', { name: index === 0 ? 'Review guest' : title, exact: true })
        await expect(reviewLink).toBeVisible()
        await reviewLink.click()
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
        if (index === 0) {
          await expect(panel.getByText(/days left/)).toBeVisible()
          await panel.getByRole('radio', { name: 'Write a review' }).click()
          await panel.getByRole('button', { name: 'Next' }).click()
          const score = panel.getByRole('radiogroup', { name: 'Cleanliness' }).getByRole('radio', { name: '5 ★' })
          await expect(score.getByText('5 ★', { exact: true })).toHaveCSS('font-family', 'Poppins')
          await score.click()
          await panel.getByRole('radiogroup', { name: 'House rules' }).getByRole('radio', { name: '5 ★' }).click()
          await panel.getByRole('radiogroup', { name: 'Communication' }).getByRole('radio', { name: '5 ★' }).click()
          await panel.getByRole('checkbox', { name: 'Neat & tidy' }).click()
          await expect(panel.getByRole('checkbox', { name: 'Neat & tidy' })).toBeChecked()
          await expect(panel.getByRole('checkbox', { name: 'Messy kitchen' })).toHaveCount(0)
          const review = panel.getByRole('textbox', { name: 'Public review' })
          await expect(review).toBeEditable()
          await expect(review).toHaveCSS('font-family', 'Poppins')
          await expect(panel.getByRole('textbox', { name: 'Private note' })).toHaveCSS('font-family', 'Poppins')
          await expect(panel.getByRole('button', { name: 'Submit to Airbnb' })).toBeVisible()
        } else {
          await expect(panel.getByText('The cabin was left tidy.')).toBeVisible()
          await expect(panel.getByText('Thanks for taking care of the cabin.')).toBeVisible()
          await expect(panel.getByRole('button', { name: 'Submit to Airbnb' })).toHaveCount(0)
        }
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`stay-host-parity-guest-review-${index === 0 ? 'form' : 'submitted'}-${width}.png`) })
        if (index === 0 && width === 375) {
          const endpoint = `/api/dashboard/bookings/${id}/guest-review`
          await page.route(url => url.pathname === endpoint, route => route.fulfill({
            status: 422, json: { message: 'Choose a different public review.' },
          }), { times: 1 })
          await panel.getByRole('radiogroup', { name: 'Cleanliness' }).getByRole('radio', { name: '3 ★' }).click()
          await panel.getByRole('radiogroup', { name: 'Communication' }).getByRole('radio', { name: '4 ★' }).click()
          await panel.getByRole('checkbox', { name: 'Messy kitchen' }).click()
          await panel.getByRole('textbox', { name: 'Public review' }).fill('The guest responded to messages.')
          await panel.getByRole('radio', { name: 'Yes', exact: true }).click()
          const posted = page.waitForRequest(request => request.method() === 'POST' && new URL(request.url()).pathname === endpoint)
          await panel.getByRole('button', { name: 'Submit to Airbnb' }).click()
          expect((await posted).postDataJSON()).toEqual({
            step: 'review', draft: 'write', public_review: 'The guest responded to messages.', is_reviewee_recommended: true,
            scores: [{ category: 'respect_house_rules', rating: 5 }, { category: 'communication', rating: 4 }, { category: 'cleanliness', rating: 3 }],
            tags: ['host_review_guest_negative_messy_kitchen'],
          })
          await expect(panel.getByText('Choose a different public review.')).toBeVisible()
        }
      }
    }
    // The month these reservations arrived in, as Earnings and Performance show it beside what the host was paid directly.
    await page.setViewportSize({ width: 375, height: 812 })
    const month = addLocalDays(now, -4).slice(0, 7)
    const picture = (name: string) => captureWholePage(page, testInfo.outputPath(`menu-parity-channel-${name}-375.png`))
    await page.goto(`${todayPath}/earnings?month=${month}`)
    await expect(page.getByTestId('dashboard-menu-performance')).toBeVisible()
    await picture('earnings')
    await page.setViewportSize({ width: 1280, height: 900 })
    await captureWholePage(page, testInfo.outputPath('stay-host-parity-earnings-1280.png'))
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${todayPath}/earnings/performance?month=${month}`)
    await expect(page.getByTestId('dashboard-menu-year')).toBeVisible()
    await expect(page.getByText('Earnings by listing', { exact: true })).toBeVisible()
    await picture('performance')
  } finally {
    try {
      if (ids.length) await localSql(baseURL!, `
        UPDATE bookings SET status = 'cancelled', cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (${ids.map(quote).join(',')});
        DELETE FROM product_channel_mappings WHERE provider = 'channex' AND property_id = 'guest-review-e2e';
      `)
    } finally { await release() }
  }
})
