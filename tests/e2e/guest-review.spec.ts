import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import { bookingEditorPath } from '../../shared/messages-contract'
import { addLocalDays } from '../../shared/calendar-date'
import { seededTenant } from './seed/manifest'
import { loginAs } from './helpers/auth'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'

test('an Airbnb reservation opens its guest review and displays a submitted review read-only', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(90_000)
  const tenant = seededTenant('lodging')
  const productId = tenant.products['cabin-63']!.id
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const now = new Date().toISOString().slice(0, 10)
  const ids: string[] = []
  const sql = (command: string) => execFileSync('corepack', ['yarn', 'wrangler', 'd1', 'execute', 'DB', '--local', '--yes', '--env', 'e2e',
    '--persist-to', `.wrangler/e2e-state-${new URL(baseURL!).port}`, '--command', command], { stdio: 'pipe' })
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
  const names = ['Sample Guest', 'Example Guest']
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    for (const [index, guest_name] of names.entries()) {
      const response = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
        product_id: productId, guest_name, adults: 1, children: 0, infants: 0, total_minor: 20_000,
        check_in_date: addLocalDays(now, -4 - index * 2), check_out_date: addLocalDays(now, -2 - index * 2),
        idempotency_key: crypto.randomUUID(),
      } })
      expect(response.status(), await response.text()).toBe(201)
      ids.push((await response.json()).booking.booking_id)
    }

    // Two synthetic provider snapshots exercise the real document reads. The D1
    // integration test drives the write, including Channex's refusal.
    const property = 'guest-review-e2e'
    sql(`
      INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (${quote(tenant.organizationId)}, ${quote(productId)}, 'channex', '${property}', 'guest-review-room', 'guest-review-rate', 'complete', 1);
      ${ids.map((id, index) => {
        const providerId = `${property}-${index}`
        const accepted = index === 1 ? { guest_review: {
          scores: [{ category: 'respect_house_rules', rating: 5 }, { category: 'communication', rating: 4 }, { category: 'cleanliness', rating: 5 }],
          public_review: 'The cabin was left tidy.', private_review: 'Thanks for taking care of the cabin.',
          is_reviewee_recommended: true, tags: ['host_review_guest_positive_neat_and_tidy'],
        } } : {}
        return `
          UPDATE bookings SET owner = 'channel', provider = 'channex', channel = 'airbnb', external_booking_id = '${providerId}', channel_booking_id = '${providerId}'
          WHERE id = ${quote(id)};
          INSERT INTO reviews (id, organization_id, booking_id, source, status, original_reference, channex_review)
          VALUES ('channex:${providerId}', ${quote(tenant.organizationId)}, ${quote(id)}, 'channex', 'channel', '${providerId}',
            ${quote(JSON.stringify({ external_booking_id: providerId, property_id: property, is_hidden: index === 0, ...accepted }))});
        `
      }).join('\n')}
    `)

    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 1440 })
      for (const [index, id] of ids.entries()) {
        const title = index === 0 ? `Leave ${names[index]} a review` : `Review sent for ${names[index]}`
        await page.goto(bookingEditorPath(tenant.slug, id))
        const reviewLink = page.getByRole('link', { name: title, exact: true })
        await expect(reviewLink).toBeVisible()
        await reviewLink.click()
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
        const panel = page.locator('#dashboard-panel-booking-guest-review')
        if (index === 0) {
          await expect(panel.getByText(/days left/)).toBeVisible()
          await panel.getByRole('radiogroup', { name: 'Cleanliness' }).getByRole('radio', { name: '5 ★' }).click()
          await expect(panel.getByRole('textbox', { name: 'Public review' })).toBeEditable()
          await expect(panel.getByRole('button', { name: 'Submit' })).toBeVisible()
        } else {
          await expect(panel.getByText('The cabin was left tidy.')).toBeVisible()
          await expect(panel.getByText('Thanks for taking care of the cabin.')).toBeVisible()
          await expect(panel.getByRole('button', { name: 'Submit' })).toHaveCount(0)
        }
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`stay-host-parity-guest-review-${index === 0 ? 'form' : 'submitted'}-${width}.png`) })
      }
    }
  } finally {
    try {
      if (ids.length) sql(`
        DELETE FROM reviews WHERE source = 'channex' AND booking_id IN (${ids.map(quote).join(',')});
        UPDATE bookings SET status = 'cancelled', cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id IN (${ids.map(quote).join(',')});
        DELETE FROM product_channel_mappings WHERE provider = 'channex' AND property_id = 'guest-review-e2e';
      `)
    } finally { await release() }
  }
})
