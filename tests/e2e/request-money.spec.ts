import { mkdir } from 'node:fs/promises'
import { devices, expect, test, type Route } from '@playwright/test'
import Stripe from 'stripe'
import { bookingEditorPath } from '../../shared/messages-contract'
import { localDateAt } from '../../utils/timezone'
import { captureWholePage } from './helpers'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seededTenant } from './seed/manifest'
import { localSql } from './test-env'

test('a host requests money for a stay, the guest pays through Stripe, and the host refunds and cancels the stay', async ({ page, context, baseURL }, info) => {
  test.setTimeout(240_000)
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
  const fixture = 'request-money-connected'
  const directory = '.github/pr-evidence/dashboard-fixes-10'
  const sizes = [{ width: 390, height: 844 }, { width: 1440, height: 900 }]
  const depositEndpoint = (id: string) => `/api/dashboard/bookings/${id}/deposit`
  const setDeposit = (id: string, amount: number, nonrefundable?: number) => page.request.put(depositEndpoint(id), {
    params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!), data: { deposit_minor: amount, deposit_nonrefundable_minor: nonrefundable },
  })
  const picture = async (name: string) => {
    for (const [suffix, viewport] of [['-1280', { width: 1280, height: 800 }], ['', { width: 375, height: 812 }]] as const) {
      await page.setViewportSize(viewport)
      await captureWholePage(page, `${directory}/request-money-${name}${suffix}.png`)
    }
  }
  let bookingId: string | undefined
  let upcomingId: string | undefined
  let moveInId: string | undefined
  const disputeId = crypto.randomUUID()
  try {
    await mkdir(directory, { recursive: true })
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.addLocatorHandler(page.getByTestId('notification-offer'), sheet => sheet.getByTestId('notification-dismiss').click())
    // Rent falls due on the 1st: from the 1st of last month, two whole months are due today and two are still to come.
    const [year, month] = localDateAt(new Date(), tenant.timezone).split('-').map(Number) as [number, number]
    const firstOfMonth = (offset: number) => new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 10)
    const created = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
      product_id: tenant.products['cabin-41']!.id, check_in_date: firstOfMonth(-1), check_out_date: firstOfMonth(3), guest_name: 'Rent Guest', guest_email: null,
      adults: 1, children: 0, infants: 0, monthly_rate_minor: 1_000_000, idempotency_key: crypto.randomUUID(),
    } })
    expect(created.status(), await created.text()).toBe(201)
    bookingId = (await created.json()).booking.booking_id as string
    const card = page.getByTestId(`today-item:unpaid:${bookingId}`)
    await page.goto(`/dashboard/${tenant.slug}`)
    await expect(card).toContainText('Set up payments')
    await picture('today-set-up-payments')
    // It opens the introduction to payments, which closes back to Today.
    await card.click()
    await expect(page).toHaveURL(url => `${url.pathname}${url.search}` === `/dashboard/${tenant.slug}/billing/payments?${new URLSearchParams({ from: 'today', back: `/dashboard/${tenant.slug}` })}`)
    await expect(page.getByRole('heading', { name: 'Blawby Payments', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Set up payments', exact: true })).toBeVisible()
    await picture('set-up-payments')
    await page.getByTestId('dashboard-navbar-close').filter({ visible: true }).click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}`)

    // The sandbox's own test-mode business, already able to take cards.
    const seller = (await stripe.accounts.list({ limit: 100 })).data.find(account => account.charges_enabled && account.capabilities?.card_payments === 'active')
    expect(seller, 'the Stripe sandbox has a connected account that can take charges').toBeTruthy()
    const account = { stripeAccount: seller!.id }
    const deliver = (event: unknown) => {
      const payload = JSON.stringify(event)
      return page.request.post('/api/stripe/payments/webhook', { data: payload, headers: { 'content-type': 'application/json',
        'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_PAYMENTS_WEBHOOK_SECRET! }) } })
    }
    const payAndDeliverInvoice = async (invoice: Stripe.Invoice) => {
      expect(invoice.livemode).toBe(false)
      const customer = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer!.id
      const method = await stripe.paymentMethods.attach('pm_card_visa', { customer }, account)
      await stripe.invoices.pay(invoice.id, { payment_method: method.id }, account)
      let paid: Stripe.Event | undefined
      await expect.poll(async () => {
        paid = (await stripe.events.list({ type: 'invoice.paid', limit: 20 }, account)).data.find(event => (event.data.object as Stripe.Invoice).id === invoice.id)
        return Boolean(paid)
      }, { timeout: 30_000 }).toBe(true)
      const delivered = await deliver({ ...paid!, account: seller!.id })
      expect(delivered.status(), await delivered.text()).toBe(200)
    }
    await localSql(baseURL!, `INSERT INTO subscription (id, plan, referenceId, status, seats) VALUES ('${fixture}', 'business', '${tenant.organizationId}', 'active', 1);
      INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, country, livemode, fee_mode, status, card_payments_status, stripe_refreshed_at)
      VALUES ('${fixture}', '${tenant.organizationId}', '${seller!.id}', '${seller!.country}', 0, 'standard', 'action_required', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)

    await page.goto(`/dashboard/${tenant.slug}`)
    await expect(card).toContainText('Continue setup')
    await captureWholePage(page, info.outputPath('today-payments-unfinished-375.png'))
    await card.click()
    await expect(page).toHaveURL(url => `${url.pathname}${url.search}` === `/dashboard/${tenant.slug}/billing/payments?${new URLSearchParams({ from: 'today', back: `/dashboard/${tenant.slug}` })}`)
    await expect(page.getByRole('link', { name: 'Continue setup', exact: true })).toBeVisible()

    const dashboard = `/dashboard/${tenant.slug}`
    await page.goto(`${dashboard}/earnings`)
    await page.getByText('Payments to collect', { exact: true }).first().waitFor({ state: 'visible' })
    await captureWholePage(page, info.outputPath('upsell-payments-earnings-375.png'))
    await page.goto(`${dashboard}/payments/unpaid`)
    await page.getByTestId(`catalog-${bookingId}`).waitFor({ state: 'visible' })
    await captureWholePage(page, info.outputPath('upsell-payments-unpaid-375.png'))
    const sheet = page.getByRole('dialog')
    const unfinished = 'We need more information before you can take card payments.'
    const payoutHeading = sheet.getByText('We need more information', { exact: true })
    for (const viewport of [{ width: 1280, height: 1100 }, { width: 375, height: 812 }]) {
      const frame = (name: string) => page.screenshot({ animations: 'disabled', path: info.outputPath(`upsell-unfinished-${name}-${viewport.width}.png`) })
      await page.setViewportSize(viewport)
      await page.goto(`${dashboard}/menu`)
      const payments = page.getByTestId('dashboard-menu-payments')
      await expect(payments).toContainText(unfinished)
      await frame('menu')
      await payments.click()
      await expect(sheet.getByText(unfinished, { exact: true })).toBeVisible()
      await frame('intro')
      await sheet.getByRole('link', { name: 'Continue setup', exact: true }).click()
      await expect(payoutHeading).toBeVisible()
      await expect(sheet.getByText(unfinished, { exact: true })).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'Continue setup', exact: true })).toBeEnabled()
      await frame('payout')
      await page.goto(`${dashboard}/payments?tab=payouts&stripe_connect=returned&from=menu`)
      await payoutHeading.waitFor({ state: 'visible' })
      await frame('return')
      await sheet.getByTestId('dashboard-navbar-close').click()
      await expect(page).toHaveURL(url => url.pathname === `${dashboard}/menu`)
    }
    await localSql(baseURL!, `UPDATE stripe_connected_accounts SET status = 'ready', card_payments_status = 'active' WHERE id = '${fixture}'`)

    // A guest the request could not reach: the card asks for their email, and saving it brings Request money.
    await page.goto(`/dashboard/${tenant.slug}`)
    await expect(card).toContainText('Add guest email')
    await picture('today-add-guest-email')
    await card.click()
    const email = page.getByRole('textbox', { name: /^Email/ })
    await expect(email).toBeVisible()
    await picture('guest-details')
    await email.fill('rent-guest@e2e.example.test')
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === `/dashboard/${tenant.slug}`)
    await expect(card).toContainText('Request money')
    await picture('today-before')

    // A stay still to come, with no email: its reservation says the same, and can be asked for its balance once it has one.
    const later = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
      product_id: tenant.products['cabin-41']!.id, check_in_date: firstOfMonth(4), check_out_date: firstOfMonth(4).replace(/01$/, '03'), guest_name: 'Later Guest', guest_email: null,
      adults: 1, children: 0, infants: 0, total_minor: 1_500_000, idempotency_key: crypto.randomUUID(),
    } })
    expect(later.status(), await later.text()).toBe(201)
    upcomingId = (await later.json()).booking.booking_id as string
    const reservation = bookingEditorPath(tenant.slug, upcomingId)
    await page.goto(`${reservation}/payment?rent_action=request`)
    await expect(page.getByText('Add an email address that can receive your request to this guest’s details.', { exact: true })).toBeVisible()
    await expect(page.getByTestId('catalog-intro')).toContainText('Later')
    await picture('sheet-no-email')
    await page.goto(`${reservation}/manage`)
    await expect(page.getByTestId('catalog-add-guest-email')).toBeVisible()
    await picture('manage-no-email')
    await page.getByTestId('catalog-add-guest-email').click()
    await email.fill('later-guest@e2e.example.test')
    await page.getByTestId('catalog-save').click()
    await expect(page).toHaveURL(url => url.pathname === reservation)
    await page.goto(`${reservation}/manage`)
    await expect(page.getByTestId('catalog-request-money')).toBeVisible()
    await picture('manage')
    await page.getByTestId('catalog-request-money').click()
    await expect(page.getByRole('textbox', { name: /^Amount/ })).toHaveValue(/^15,?000(\.00)?$/)
    // Stripe stops card payments for exactly the request the host sends: the Worker refuses the submitted form. The stop is a row every read sees, and
    // the open sheet reads again on changes it hears (the email just saved is one, a second after its save), which would rightly offer Set up payments
    // instead. So no sheet read runs while the row says stopped, and it is back before the refusal reaches the page.
    const cardPayments = (status: string) => localSql(baseURL!, `UPDATE stripe_connected_accounts SET card_payments_status = '${status}' WHERE id = '${fixture}'`)
    let stopped: Promise<void> | undefined
    const reading = new Set<Promise<void>>()
    const documents = (url: URL) => url.pathname === '/api/dashboard/catalog'
    const read = async (route: Route) => {
      while (stopped) await stopped
      const done = route.fetch().then(response => route.fulfill({ response }))
      reading.add(done)
      await done.finally(() => reading.delete(done))
    }
    await page.route(documents, read)
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.route(url => url.pathname === `/api/dashboard/bookings/${upcomingId}/rent-link`, async route => {
      let resume!: () => void
      stopped = new Promise(resolve => { resume = resolve })
      let response
      try {
        await Promise.all(reading)
        await cardPayments('restricted')
        response = await route.fetch()
        await cardPayments('active')
      } finally {
        stopped = undefined
        resume()
      }
      await route.fulfill({ response })
    }, { times: 1 })
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    const refusal = page.getByRole('alert').filter({ hasText: 'Set up payments to request money from your guests.' })
    await expect(refusal).toBeInViewport({ ratio: 1 })
    const [said, button] = [(await refusal.boundingBox())!, (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!]
    expect(said.y + said.height).toBeLessThanOrEqual(button.y)
    await page.screenshot({ path: `${directory}/request-money-refused-1024.png` })
    await page.unroute(documents, read)
    // The balance is paid in cash while the sheet is open: the sheet says there is nothing left to ask for, and no longer offers Send.
    const cash = await page.request.post(`/api/dashboard/bookings/${upcomingId}/payments`, { params: { org: tenant.slug }, data: {
      amount_minor: 1_500_000, method: 'cash', paid_on: localDateAt(new Date(), tenant.timezone), idempotency_key: crypto.randomUUID(),
    } })
    expect(cash.ok(), await cash.text()).toBe(true)
    await expect(page.getByText('Nothing is left to pay on this stay.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
    await picture('nothing-left')

    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`/dashboard/${tenant.slug}`)
    await card.click()
    await expect(page.getByTestId('catalog-intro').getByRole('heading', { name: 'Request money', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Request money', exact: true })).toHaveCount(1)
    const amount = page.getByRole('textbox', { name: /^Amount/ })
    await expect(amount).toHaveValue(/^20,?000(\.00)?$/)
    await expect(page.getByText('Let Rent know why you’re requesting money.', { exact: true })).toBeVisible()
    await picture('sheet')
    // Five baht of a month would be less than Stripe can charge.
    await amount.fill('19995')
    await expect(page.getByText('Request up to THB 19,990.00, or at least THB 20,000.00.', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
    await picture('sheet-too-little-left')
    await amount.fill('15000')
    await picture('sheet-part')
    await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Thank you for staying with us.')
    const sent = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/rent-link'))
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor({ state: 'visible' })
    await picture('sheet-review')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    const answer = await sent
    expect(answer.status(), await answer.text()).toBe(200)
    const history = `${bookingEditorPath(tenant.slug, bookingId)}/payment?${new URLSearchParams({ rent_action: 'history', back: dashboard })}`
    const cancelRequest = page.getByTestId('catalog-cancel-request').getByText('Cancel request', { exact: true })
    const expectPaymentHistory = async () => {
      await expect(page).toHaveURL(url => `${url.pathname}${url.search}` === history)
      await expect(page.getByRole('heading', { name: 'Payments', exact: true })).toBeVisible()
      await expect(page.getByText(/Awaiting payment/)).toBeVisible()
      await expect(cancelRequest).toBeVisible()
      await expect(amount).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Record payment', exact: true })).toHaveCount(0)
    }
    await expectPaymentHistory()
    await picture('reservation-awaiting')
    // A sent request does not change: another is sent once the host cancels it.
    await cancelRequest.click()
    await expect(page.getByText('Your guest can no longer pay it. If they saved a payment method for it, automatic payments stop too.', { exact: true })).toBeVisible()
    await picture('request-cancel')
    await page.goto(`/dashboard/${tenant.slug}`)
    await expect(card).toContainText('Money requested · ')
    await picture('today-after')
    await card.click()
    await expectPaymentHistory()
    const backFromHistory = page.locator('#dashboard-panel-booking-payment').getByRole('link', { name: 'Back', exact: true })
    await expect(backFromHistory).toHaveAttribute('href', dashboard)
    await backFromHistory.click()
    await expect(page).toHaveURL(url => url.pathname + url.search === dashboard)
    await expect(card).toBeInViewport()

    // The guest opens the link of the message they were sent.
    const booked = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })
    const conversationId = (await booked.json()).booking.conversation_id as string
    await page.goto(`/dashboard/${tenant.slug}/messages/${conversationId}`)
    await expect(page.getByText(/Thank you for staying with us\./).first()).toBeVisible()
    // Stripe's address is drawn as what it does.
    const bubble = page.getByTestId(/^conversation-bubble:/).filter({ hasText: 'Thank you for staying with us.' })
    await expect(bubble.getByRole('link', { name: 'Pay THB 15,000.00', exact: true })).toBeVisible()
    await expect(bubble).not.toContainText('https://')
    const { x, width } = (await bubble.boundingBox())!
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + width).toBeLessThanOrEqual(375)
    expect(await bubble.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0)
    await picture('conversation')
    const link = /https:\/\/invoice\.stripe\.com\/\S+/.exec(await (await page.request.get(`/api/messages/${conversationId}`)).text())?.[0].replace(/[\\"].*$/, '')
    expect(link).toBeTruthy()
    // Stripe chooses its phone layout by the browser's name, not its width, and scrolls inside the page: the window is tall enough for all of it.
    for (const [suffix, options] of [['', { viewport: { width: 375, height: 1300 }, isMobile: true, hasTouch: true, userAgent: devices['Pixel 7'].userAgent }], ['-1280', { viewport: { width: 1280, height: 1400 } }]] as const) {
      const guest = await context.browser()!.newPage(options)
      await guest.goto(link!)
      await expect(guest.getByText(/15,000/).first()).toBeVisible({ timeout: 30_000 })
      await expect(guest.getByRole('button', { name: /^Pay\b/ }).last()).toBeVisible({ timeout: 30_000 })
      // The ways to pay load after the page, in Stripe's payment frame. Its helper frames come and go meanwhile.
      await expect(guest.frameLocator('iframe[src*="elements-inner-payment"]').getByText('Card', { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 })
      await guest.screenshot({ path: `${directory}/request-money-stripe-page${suffix}.png` })
      await guest.close()
    }

    // Paid with Stripe's test card; Stripe's own event for it is delivered as Stripe signs it.
    const invoice = (await stripe.invoices.list({ limit: 20, status: 'open' }, account)).data.find(entry => entry.metadata?.blawby_booking_id === bookingId)!
    const paymentId = invoice.metadata?.blawby_payment_id
    expect(paymentId).toBeTruthy()
    const paymentPath = `${dashboard}/bookings/payment/${paymentId}`
    await payAndDeliverInvoice(invoice)
    await page.goto(`${bookingEditorPath(tenant.slug, bookingId)}/payment`)
    await expect(page.getByText(/^Paid · /)).toBeVisible()
    await picture('reservation-paid')
    await page.getByRole('link', { name: 'Review details', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === paymentPath)
    await expect(page.getByText(/15,000/).first()).toBeVisible()
    const { booking } = await (await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })).json() as { booking: { installments: Array<{ paid_minor: number }> } }
    expect(booking.installments.map(month => month.paid_minor).slice(0, 2)).toEqual([1_000_000, 500_000])

    // An invitation to authorize later rent draws its page the same way.
    await page.goto(`${bookingEditorPath(tenant.slug, bookingId)}/payment`)
    await page.getByTestId('catalog-rent-autopay-invite').click()
    await page.getByRole('switch', { name: 'I reviewed the rent periods, receipts and first collection.', exact: true }).click()
    const invited = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/rent-link'))
    await page.getByTestId('catalog-save').click()
    const invitation = await invited
    expect(invitation.status(), await invitation.text()).toBe(200)
    await page.goto(`/dashboard/${tenant.slug}/messages/${conversationId}`)
    const invite = page.getByTestId(/^conversation-bubble:/).filter({ hasText: 'Set up automatic rent payments' })
    await expect(invite.getByRole('link', { name: 'Save your payment method', exact: true })).toBeVisible()
    await expect(invite).not.toContainText('https://')
    await picture('conversation-autopay')
    const leaseDeposit = await setDeposit(bookingId, 30000, 5000)
    expect(leaseDeposit.status(), await leaseDeposit.text()).toBe(200)
    const lease = bookingEditorPath(tenant.slug, bookingId)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${lease}/deposit/required`)
      await expect(page.getByText('Enter the part your lease says the tenant won’t get back. We show this beside the deposit before they pay.', { exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-terms-${size.width}.png`)
      await page.goto(`${lease}/payment?rent_action=request`)
      await expect(page.getByRole('switch', { name: /^Security deposit/ })).toBeVisible()
      await expect(page.getByText('One-time charges', { exact: true })).toBeVisible()
      // The host reads what the request comes to before sending it, as they type it.
      const total = page.getByTestId('form-total')
      const rent = Number(await page.getByRole('textbox', { name: 'Rent', exact: true }).inputValue())
      const money = (amount: number) => `THB ${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}`
      await expect(total).toHaveText(`Total${money(rent + 300)}`)
      await page.getByRole('button', { name: 'Add a charge', exact: true }).click()
      await page.getByRole('textbox', { name: 'What it’s for Charge', exact: true }).fill('Spare key')
      await page.getByRole('textbox', { name: 'Amount Charge', exact: true }).fill('25')
      await expect(total).toHaveText(`Total${money(rent + 300 + 25)}`)
      await captureWholePage(page, `${directory}/lease-deposit-move-in-form-${size.width}.png`)
    }
    const moveInRequest = await page.request.post(`/api/dashboard/bookings/${bookingId}/rent-link`, {
      params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!), data: {
        operation: 'request_money', deposit: true, charges: [{ label: 'Spare key', amount_minor: 2500 }], note: 'Move-in payment for your stay.', idempotency_key: crypto.randomUUID(),
      },
    })
    expect(moveInRequest.status(), await moveInRequest.text()).toBe(200)
    const moveInAsked = await moveInRequest.json() as { amount_minor: number; autopay_requested: boolean }
    expect(moveInAsked.autopay_requested).toBe(true)
    await page.goto(`${dashboard}/messages/${conversationId}`)
    const moveInMessage = page.getByTestId(/^conversation-bubble:/).filter({ hasText: 'Move-in payment for your stay.' })
    await expect(moveInMessage.getByRole('link', { name: /^Pay THB/ })).toBeVisible()
    const opened = context.waitForEvent('page')
    await moveInMessage.getByRole('link', { name: /^Pay THB/ }).click()
    const tenantPreview = await opened
    await expect(tenantPreview).toHaveURL(url => url.origin === new URL(baseURL!).origin && url.pathname === '/rent-autopay')
    try {
      for (const size of sizes) {
        await tenantPreview.setViewportSize(size)
        await tenantPreview.reload()
        await expect(tenantPreview.getByRole('heading', { name: 'Move-in costs', exact: true })).toBeVisible()
        const lines = tenantPreview.locator('dl').first().locator('> div')
        await expect(lines.first()).toContainText('Security deposit')
        await expect(lines.first()).toContainText('THB 50.00 is nonrefundable')
        await expect(lines.first().locator('dd')).toHaveText('THB 300.00')
        await expect(lines.filter({ hasText: 'Spare key' }).locator('dd')).toHaveText('THB 25.00')
        await expect(lines.last()).toContainText('Total')
        await expect(lines.last().locator('dd')).toHaveText(`THB ${(moveInAsked.amount_minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`)
        await captureWholePage(tenantPreview, `${directory}/lease-deposit-tenant-costs-${size.width}.png`)
      }
    } finally { await tenantPreview.close() }

    // Stripe reports the tenant saved a payment method it cannot charge: the host reads that, and can still cancel the request.
    const asked = (await stripe.checkout.sessions.list({ limit: 20, status: 'open' }, account)).data.find(entry => entry.metadata?.blawby_booking_id === bookingId)!
    const unchargeable = { id: `evt_${crypto.randomUUID()}`, object: 'event', type: 'checkout.session.completed', livemode: false, account: seller!.id, created: Math.floor(Date.now() / 1000), data: { object: { ...asked, status: 'complete' } } }
    expect((await deliver(unchargeable)).status()).toBe(500)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${bookingEditorPath(tenant.slug, bookingId)}/payment?rent_action=history`)
      const failed = page.getByTestId('catalog-money-request')
      await expect(failed).toContainText('Payment failed')
      await expect(failed).toContainText('We couldn’t schedule the payment the guest approved.')
      await expect(page.getByTestId('catalog-cancel-request')).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-payment-failed-${size.width}.png`)
    }
    await page.getByTestId('catalog-cancel-request').getByText('Cancel request', { exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel request', exact: true }).click()
    await expect(page.getByTestId('catalog-cancel-request')).toHaveCount(0)
    expect((await stripe.checkout.sessions.retrieve(asked.id, {}, account)).status).toBe('expired')

    // The host returns the entire invoice payment before cancelling the reservation.
    await page.goto(paymentPath)
    await page.getByTestId(`catalog-${paymentId}-refund`).filter({ visible: true }).click()
    await page.getByRole('textbox', { name: /^Amount/ }).fill('15000')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(page.getByText('Send THB 15,000.00?', { exact: true })).toBeVisible()
    const approval = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/dashboard/payments/refund')
    await page.getByRole('button', { name: 'Approve and send money', exact: true }).click()
    const refund = await approval
    expect(refund.status(), await refund.text()).toBe(200)
    expect(await refund.json()).toMatchObject({ stripe_refund_id: expect.stringMatching(/^re_/), status: 'succeeded' })
    await expect(page).toHaveURL(url => url.pathname === `${dashboard}/earnings/refunds`)

    await page.goto(paymentPath)
    await expect(page.getByText('Refund sent', { exact: true })).toBeVisible()
    await expect(page.getByTestId(`catalog-${paymentId}-refund`)).toHaveCount(0)
    await picture('payment-refunded')

    const paidStay = bookingEditorPath(tenant.slug, bookingId)
    await page.goto(paidStay)
    await page.getByRole('link', { name: 'Manage reservation', exact: true }).click()
    await page.getByRole('link', { name: 'Cancel reservation', exact: true }).click()
    await page.getByRole('button', { name: 'Cancel stay', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === paidStay)
    await expect(page.getByText('Reservation cancelled', { exact: true })).toBeVisible()
    const cancelled = await page.request.get(`/api/dashboard/bookings/${bookingId}`, { params: { org: tenant.slug } })
    expect(cancelled.status()).toBe(200)
    expect((await cancelled.json()).booking).toMatchObject({
      booking_id: bookingId,
      status: 'cancelled',
      online_payments: [{ payment_id: paymentId, captured_minor: 1_500_000, refunded_minor: 1_500_000 }],
    })
    await picture('reservation-cancelled')

    const moveIn = await page.request.post('/api/dashboard/bookings', { params: { org: tenant.slug }, data: {
      product_id: tenant.products['cabin-41']!.id, check_in_date: firstOfMonth(-3), check_out_date: firstOfMonth(-3).replace(/01$/, '03'),
      guest_name: 'Move-in Guest', guest_email: 'move-in@e2e.example.test', adults: 1, children: 0, infants: 0,
      total_minor: 50000, idempotency_key: crypto.randomUUID(),
    } })
    expect(moveIn.status(), await moveIn.text()).toBe(201)
    const moveInBooking = (await moveIn.json()).booking
    moveInId = moveInBooking.booking_id as string
    const terms = await setDeposit(moveInId, 30000, 15000)
    expect(terms.status(), await terms.text()).toBe(200)
    const requestMoveIn = () => page.request.post(`/api/dashboard/bookings/${moveInId}/rent-link`, {
      params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!),
      data: { operation: 'request_money', deposit: true, idempotency_key: crypto.randomUUID() },
    })
    const recordCash = () => page.request.post(`${depositEndpoint(moveInId)}/entries`, { params: { org: tenant.slug }, headers: authRequestHeaders(baseURL!), data: {
      kind: 'received', amount_minor: 10000, method: 'cash', paid_on: localDateAt(new Date(), tenant.timezone), idempotency_key: crypto.randomUUID(),
    } })
    const askMoveIn = await requestMoveIn()
    expect(askMoveIn.status(), await askMoveIn.text()).toBe(200)
    // While the request is open, what it is made of cannot change. The host cancels it, makes the change, and sends another.
    const refusedReceipt = await recordCash()
    expect(refusedReceipt.status(), await refusedReceipt.text()).toBe(409)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${bookingEditorPath(tenant.slug, moveInId)}/deposit/required`)
      await page.getByRole('textbox', { name: 'Amount (THB)', exact: true }).fill('400')
      await page.getByTestId('catalog-save').click()
      await expect(page.getByText('You already sent a payment request for this stay. Cancel it, make your change, then send a new one.', { exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-request-open-${size.width}.png`)
      await page.goto(`${bookingEditorPath(tenant.slug, moveInId)}/payment?rent_action=history`)
      await expect(page.getByTestId('catalog-cancel-request')).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-cancel-request-${size.width}.png`)
    }
    await page.getByTestId('catalog-cancel-request').getByText('Cancel request', { exact: true }).click()
    const cancelAnswer = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/rent-link'))
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel request', exact: true }).click()
    expect((await cancelAnswer).status()).toBe(200)
    await expect(page.getByTestId('catalog-cancel-request')).toHaveCount(0)
    const receipt = await recordCash()
    expect(receipt.status(), await receipt.text()).toBe(201)
    const askAgain = await requestMoveIn()
    expect(askAgain.status(), await askAgain.text()).toBe(200)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${dashboard}/messages/${moveInBooking.conversation_id}`)
      await expect(page.getByRole('link', { name: 'Pay THB 700.00', exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-revised-request-${size.width}.png`)
      await page.goto(dashboard)
      await expect(page.getByTestId(`today-item:unpaid:${moveInId}`)).toContainText('Money requested · ')
      await captureWholePage(page, `${directory}/lease-deposit-today-request-${size.width}.png`)
    }
    await page.goto(`${dashboard}/messages/${moveInBooking.conversation_id}`)
    const replacementOpened = context.waitForEvent('page')
    await page.getByRole('link', { name: 'Pay THB 700.00', exact: true }).click()
    const replacementPage = await replacementOpened
    await expect(replacementPage.getByText(/(?:THB|฿)\s*700\.00/u).first()).toBeVisible({ timeout: 30_000 })
    await replacementPage.close()
    const replacement = (await stripe.invoices.list({ status: 'open', limit: 30 }, account)).data.find(entry => entry.metadata?.blawby_booking_id === moveInId)!
    expect(replacement.amount_due).toBe(70000)
    await payAndDeliverInvoice(replacement)
    const depositPath = `${bookingEditorPath(tenant.slug, moveInId)}/deposit`
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${depositPath}/return`)
      const returnTotal = page.locator('#dashboard-panel-booking-deposit-return').getByTestId('catalog-total')
      await expect(returnTotal.getByText('To return', { exact: true })).toBeVisible()
      await expect(returnTotal.getByText('THB 150.00', { exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-return-review-${size.width}.png`)
    }
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(`${dashboard}/earnings/transactions?q=Move-in`)
      await expect(page.getByText('Paid · Move-in Guest', { exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-transaction-${size.width}.png`)
      await page.goto(`${dashboard}/earnings/performance?month=${firstOfMonth(0).slice(0, 7)}`)
      await expect(page.getByTestId('dashboard-menu-selected-month').getByText('Paid', { exact: true })).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-performance-${size.width}.png`)
      await page.goto(`${dashboard}/insights/rates/income-by-channel?start_date=${firstOfMonth(-3)}&end_date=${localDateAt(new Date(), tenant.timezone)}`)
      await expect(page.getByText('Income by channel', { exact: true }).first()).toBeVisible()
      await captureWholePage(page, `${directory}/lease-deposit-insights-${size.width}.png`)
    }
    await localSql(baseURL!, `INSERT INTO payment_disputes(id,payment_id,stripe_dispute_id,amount,currency,reason,status,updated_at)
      SELECT '${disputeId}',id,'du_evidence',captured_amount,currency,'general','needs_response',updated_at
      FROM payments WHERE id='${replacement.metadata!.blawby_payment_id}' AND captured_amount > 0`)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await page.goto(depositPath)
      await expect(page.getByText('Wait until the payment dispute is resolved before returning this deposit.', { exact: true })).toBeVisible()
      await expect(page.getByTestId('catalog-return')).toHaveCount(0)
      await captureWholePage(page, `${directory}/lease-deposit-disputed-${size.width}.png`)
      await page.goto(`${depositPath}/return`)
      const returnPane = page.locator('#dashboard-panel-booking-deposit-return')
      await expect(returnPane.getByText('Wait until the payment dispute is resolved before returning this deposit.', { exact: true })).toBeVisible()
      await expect(returnPane.getByTestId('catalog-save')).toHaveCount(0)
      await captureWholePage(page, `${directory}/lease-deposit-return-paused-${size.width}.png`)
    }
  } finally {
    try {
      await localSql(baseURL!, `DELETE FROM payment_disputes WHERE id = '${disputeId}'; DELETE FROM stripe_connected_accounts WHERE id = '${fixture}'; DELETE FROM subscription WHERE id = '${fixture}'${
        [bookingId, upcomingId, moveInId].map(id => id ? `; UPDATE bookings SET status = 'cancelled' WHERE id = '${id}'; DELETE FROM tasks WHERE subject_id = '${id}'` : '').join('')}`)
    } finally { await release() }
  }
})
