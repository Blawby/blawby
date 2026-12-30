import { expect, test, type Page } from '@playwright/test'
import { dismissPreviewToolbar, waitForNuxtHydration } from './helpers'
import { loginAs } from './helpers/auth'
import { mcpData, mcpRequest } from './helpers/mcp'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import type { Product, CatalogProduct } from '../../server/types/products'
import type { DashboardLocation } from '../../composables/useDashboardOrganization'
import type { CatalogScreenDocument } from '../../shared/catalog-screen'
import { ACCOUNT_SETTINGS_DESTINATION } from '../../shared/account-screen'
import { countCatalog, type CatalogCounts } from '../../utils/product-presentation'
import { seed, seededTenant } from './seed/manifest'
import { readLocalTenant } from './test-env'
import { addLocalDays, calendarDayOffset } from '../../shared/calendar-date'
import { homeCalendarWindowSchema } from '../../shared/home-calendar-viewport'
import { platformText } from '../../shared/platform-locales'
import { localDateAt } from '../../utils/timezone'
const WIDE = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

/** The panes on screen, left to right, by the id each DashboardIndexPanel/LeafPanel is given. */
async function visiblePanes(page: Page): Promise<string[]> {
  return page.locator('[id^="dashboard-panel-"]').evaluateAll(elements => elements
    .filter(element => element.getBoundingClientRect().width > 0)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map(element => element.id.replace('dashboard-panel-', '')))
}

async function expectPanes(page: Page, panes: string[]) {
  await expect.poll(() => visiblePanes(page)).toEqual(panes)
}

async function open(page: Page, path: string) {
  const response = await page.goto(path)
  expect(response?.status()).toBe(200)
  await waitForNuxtHydration(page)
}

async function expectPhoneTaskStrip(page: Page, view: 'scoped' | 'full' = 'scoped', searchOpen = false) {
  const header = page.getByTestId('tasks-header')
  const heading = header.getByTestId('tasks-heading')
  const strip = header.getByTestId('tasks-controls')
  const back = heading.getByTestId('tasks-back')
  const title = heading.getByTestId('tasks-title')
  const fullTasks = header.getByTestId('today-full-tasks')
  const toggle = heading.getByTestId('tasks-search-toggle')
  const search = header.getByTestId('tasks-search')
  const tasksTitle = platformText('en', 'cms_metadata.notifications.tasks')
  await expect(heading.getByRole('heading', { name: tasksTitle, exact: true })).toHaveCount(1)
  await expect(back).toHaveAccessibleName(platformText('en', 'cms.back'))
  await expect(title).toBeInViewport({ ratio: 1 })
  await expect(back).toBeInViewport({ ratio: 1 })
  await expect(toggle).toBeInViewport({ ratio: 1 })
  await expect(toggle).toHaveAttribute('aria-expanded', String(searchOpen))
  await expect(toggle).toHaveAccessibleName(platformText('en', searchOpen ? 'cms.close_search' : 'cms.search_tasks'))
  if (searchOpen) {
    await expect(search).toBeInViewport({ ratio: 1 })
    await expect(search).toHaveAccessibleName(platformText('en', 'cms.search_tasks'))
  } else {
    await expect(search).toHaveCount(0)
  }
  await expect(strip).toBeInViewport({ ratio: 1 })
  const ranges = strip.getByRole('tablist', { name: platformText('en', 'cms.work_view'), exact: true })
  const kinds = strip.getByRole('tablist', { name: platformText('en', 'cms.type'), exact: true })
  await expect(ranges.getByRole('tab')).toHaveCount(3)
  await expect(kinds.getByRole('tab')).toHaveCount(7)
  const chips = strip.locator('[role="tab"], [data-testid="tasks-assigned-to-me"]')
  await expect.poll(() => chips.evaluateAll(elements => elements.map(element => element.getAttribute('data-testid')))).toEqual([
    'tasks-today', 'tasks-upcoming', 'tasks-history', 'tasks-kind-all', 'tasks-assigned-to-me', 'tasks-kind-turnover',
    'tasks-kind-maintenance', 'tasks-kind-booking_change', 'tasks-kind-message_delivery', 'tasks-kind-order_fulfillment', 'tasks-kind-booking_review',
  ])
  if (view === 'scoped') {
    await expect(fullTasks).toHaveText('View all')
    await expect(heading.getByRole('link', { name: 'View all', exact: true }).and(fullTasks)).toBeInViewport({ ratio: 1 })
  } else {
    await expect(fullTasks).toHaveCount(0)
  }
  await expect(strip.getByText(tasksTitle, { exact: true })).toHaveCount(0)
  await expect.poll(() => chips.evaluateAll(elements => {
    const centers = elements.map(element => {
      const { top, height } = element.getBoundingClientRect()
      return top + height / 2
    })
    return Math.max(...centers) - Math.min(...centers)
  })).toBeLessThanOrEqual(1)
  const [backBox, titleBox, toggleBox, headingBox, stripBox] = await Promise.all([
    back.boundingBox(), title.boundingBox(), toggle.boundingBox(), heading.boundingBox(), strip.boundingBox(),
  ])
  const headingCenters = [backBox!, titleBox!, toggleBox!].map(box => box.y + box.height / 2)
  expect(titleBox!.height).toBeGreaterThan(1)
  expect(Math.max(...headingCenters) - Math.min(...headingCenters)).toBeLessThanOrEqual(1)
  expect(backBox!.x + backBox!.width).toBeLessThanOrEqual(titleBox!.x)
  if (view === 'scoped') {
    const linkBox = (await fullTasks.boundingBox())!
    expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(linkBox.x)
    expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(toggleBox!.x)
    expect(Math.abs(linkBox.y + linkBox.height / 2 - headingCenters[2]!)).toBeLessThanOrEqual(1)
  } else {
    expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(toggleBox!.x)
  }
  const headingBottom = headingBox!.y + headingBox!.height
  expect(stripBox!.y).toBeGreaterThanOrEqual(headingBottom)
  expect(Math.abs(stripBox!.x - headingBox!.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(stripBox!.width - headingBox!.width)).toBeLessThanOrEqual(1)
  if (searchOpen) {
    const field = (await search.boundingBox())!
    expect(field.y).toBeGreaterThanOrEqual(headingBottom)
    expect(field.y + field.height).toBeLessThanOrEqual(stripBox!.y)
    expect(Math.abs(field.x - stripBox!.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(field.width - stripBox!.width)).toBeLessThanOrEqual(1)
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(PHONE.width)
}

test('Today renders daily cleaning assignments from the workspace document', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-03']!
  const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
  const call = async <T>(toolName: string, args: Record<string, unknown>) => {
    const response = await mcpRequest(page.request, baseURL!, { method: 'tools/call', organizationId: tenant.organizationId,
      toolName, args: { organization_id: tenant.organizationId, ...args } })
    expect(response.status()).toBe(200)
    return mcpData<T>(await response.json())
  }
  const today = localDateAt(new Date(), tenant.timezone)
  let stay: { booking_id: string; version: number } | undefined
  let previous: boolean | undefined
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const { team } = await call<{ team: { host: { name: string }; offer_cleans_on_decline: boolean } }>('get_home_team', { product_id: home.id })
    previous = team.offer_cleans_on_decline
    await call('update_home_team', { product_id: home.id, cleaning: { offer_cleans_on_decline: true } })
    stay = await call('create_product_booking', { product_id: home.id, check_in_date: addLocalDays(today, -1), check_out_date: today,
      guest_name: 'Taylor Day', adults: 1, total_minor: 230_000, idempotency_key: `daily-cleaning-${today}` })
    const sheet = page.getByTestId('notification-offer')
    await page.addLocatorHandler(sheet, () => sheet.getByTestId('notification-dismiss').click())
    await page.setViewportSize(WIDE)
    await open(page, `/dashboard/${tenant.slug}`)
    const cleaning = page.getByTestId('cleaning-assignments')
    await expect(cleaning.getByRole('heading', { name: 'Cleaning', exact: true })).toBeVisible()
    await expect(cleaning.getByText(team.host.name, { exact: true })).toBeVisible()
    await expect(cleaning.getByText('Cabin 03', { exact: true })).toBeVisible()
    await cleaning.screenshot({ path: testInfo.outputPath('today-cleaning-assignments.png') })

    const agenda = `/dashboard/${tenant.slug}`
    const items = page.getByTestId('today-list').locator('[data-testid^="today-item:"]')
    const itemIds = () => items.evaluateAll(cards => cards.map(card => card.getAttribute('data-testid')!))
    const params = () => Object.fromEntries(new URL(page.url()).searchParams)
    const countHeading = page.getByTestId('today-title')
    const countLinks = countHeading.locator('a[data-testid^="today-count-"]')
    const expectCountHeading = async () => {
      await expect(countHeading).toHaveRole('heading')
      const links = await countLinks.all()
      const labels = await countLinks.allTextContents()
      const sentence = `You have ${new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(labels)}`
      await expect.poll(() => countHeading.textContent()).toBe(sentence)
      await expect(countHeading.getByRole('link')).toHaveCount(links.length)
      await expect(countHeading).toHaveCSS('text-decoration-line', 'none')
      expect(await countHeading.locator('*').evaluateAll(elements => elements
        .filter(element => getComputedStyle(element).textDecorationLine.includes('underline'))
        .map(element => element.getAttribute('data-testid')))).toEqual(await countLinks.evaluateAll(anchors =>
        anchors.map(anchor => anchor.getAttribute('data-testid'))))
      for (const link of links) {
        await expect(link).toHaveCSS('display', 'inline')
        await expect(link).toHaveCSS('padding', '0px')
        await expect(link).toHaveCSS('border-width', '0px')
        await expect(link).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      }
    }
    await page.setViewportSize(PHONE)
    const arrivalsAndDepartures = (await itemIds()).filter(id => /^today-item:(arrival|departure):/.test(id))
    expect(arrivalsAndDepartures).toContain(`today-item:departure:${stay.booking_id}`)
    const reservations = countLinks.and(countHeading.getByTestId('today-count-reservation'))
    const reservationLabel = platformText('en', 'cms_metadata.today.count_reservation_count_reservations', { count: arrivalsAndDepartures.length })
    await expect(reservations).toHaveText(reservationLabel)
    await expect(reservations).toHaveAccessibleName(reservationLabel)
    await expect(reservations).toHaveAttribute('href', `${agenda}?category=reservation`)
    await expectCountHeading()
    await reservations.click()
    await expect.poll(params).toEqual({ category: 'reservation' })
    await expect.poll(itemIds).toEqual(arrivalsAndDepartures)

    await page.getByTestId('today-range-upcoming').click()
    await expect.poll(params).toEqual({ range: 'upcoming' })
    const cleans = countLinks.and(countHeading.getByTestId('today-count-clean'))
    await expect(reservations).toBeVisible()
    await expect(cleans).toBeVisible()
    await expectCountHeading()
    const upcoming = await itemIds()
    await page.screenshot({ path: testInfo.outputPath('today-upcoming-categories-phone.png') })
    for (const [category, type, labelKey] of [
      ['reservation', 'booking', 'cms_metadata.today.count_upcoming_reservation_count_upcoming_reservations'],
      ['clean', 'task', 'cms_metadata.today.count_upcoming_home_to_clean_count_upcoming_homes_to_clean'],
    ] as const) {
      const expected = upcoming.filter(id => id.startsWith(`today-item:${type}:`))
      expect(expected.length).toBeGreaterThan(0)
      const count = countLinks.and(countHeading.getByTestId(`today-count-${category}`))
      const label = platformText('en', labelKey, { count: expected.length })
      await expect(count).toHaveText(label)
      await expect(count).toHaveAccessibleName(label)
      await expect(count).toHaveAttribute('href', `${agenda}?category=${category}&range=upcoming`)
      await count.focus()
      await expect(count).toBeFocused()
      await page.keyboard.press('Enter')
      await expect.poll(() => new URL(page.url()).pathname).toBe(agenda)
      await expect.poll(params).toEqual({ range: 'upcoming', category })
      await expect.poll(itemIds).toEqual(expected)
      await open(page, page.url())
      if (category === 'clean') {
        await expectPhoneTaskStrip(page)
        await expect(page.getByTestId('tasks-upcoming')).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByTestId('tasks-kind-turnover')).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByTestId('tasks-kind-turnover')).toBeInViewport({ ratio: 1 })
        const heading = page.getByTestId('tasks-heading')
        const fullTasks = heading.getByTestId('today-full-tasks')
        const fullTasksPath = `${agenda}?view=tasks&range=upcoming&kind=turnover`
        await expect(fullTasks).toHaveAttribute('href', fullTasksPath)
        await expect(heading.getByTestId('tasks-back')).toHaveAttribute('href', `${agenda}?range=upcoming`)
        const toggle = page.getByTestId('tasks-search-toggle')
        const search = page.getByTestId('tasks-search')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(search).toHaveCount(0)
        await toggle.click()
        await expectPhoneTaskStrip(page, 'scoped', true)
        await expect(search).toBeFocused()
        await expect(fullTasks).toHaveAttribute('href', `${fullTasksPath}&search=1`)
        await expect.poll(params).toEqual({ range: 'upcoming', category, search: '1' })
        await expect.poll(itemIds).toEqual(expected)
        await search.fill('cleaning')
        await expect(fullTasks).toHaveAttribute('href', `${fullTasksPath}&q=cleaning&search=1`)
        await expect(page.getByTestId('tasks-upcoming')).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByTestId('tasks-kind-turnover')).toHaveAttribute('aria-selected', 'true')
        const strip = page.getByTestId('tasks-controls')
        const otherTasks = strip.getByTestId('tasks-kind-booking_review')
        await strip.hover()
        await page.mouse.wheel(await strip.evaluate(element => element.scrollWidth - element.clientWidth), 0)
        await expect(otherTasks).toBeInViewport({ ratio: 1 })
        await expectPhoneTaskStrip(page, 'scoped', true)
        await search.press('Escape')
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(toggle).toBeFocused()
        await expect(search).toHaveCount(0)
        await expectPhoneTaskStrip(page)
      }
      await expect.poll(params).toEqual({ range: 'upcoming', category })
      await expect.poll(itemIds).toEqual(expected)
      await page.screenshot({ path: testInfo.outputPath(`today-upcoming-${category}-phone.png`) })
      if (category === 'clean') {
        const fullTasks = page.getByTestId('tasks-heading').getByTestId('today-full-tasks')
        const countUrl = page.url()
        await fullTasks.focus()
        await expect(fullTasks).toBeFocused()
        await expect(fullTasks).toBeInViewport({ ratio: 1 })
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(new URL(`${agenda}?view=tasks&range=upcoming&kind=turnover`, baseURL).href)
        await expectPhoneTaskStrip(page, 'full')
        await expect(page.getByTestId('tasks-upcoming')).toHaveAttribute('aria-selected', 'true')
        await expect(page.getByTestId('tasks-kind-turnover')).toHaveAttribute('aria-selected', 'true')
        for (const id of expected) await expect(page.getByTestId('tasks-body').getByTestId(id)).toBeVisible()
        await page.goBack()
        await expect(page).toHaveURL(countUrl)
        await expect.poll(itemIds).toEqual(expected)
      }
      await page.getByTestId(category === 'clean' ? 'tasks-back' : 'today-range-upcoming').click()
      await expect.poll(params).toEqual({ range: 'upcoming' })
      await expect.poll(itemIds).toEqual(upcoming)
    }
  } finally {
    try {
      if (stay) await call('cancel_product_booking', { booking_id: stay.booking_id, version: stay.version, idempotency_key: `cancel-daily-cleaning-${today}` })
      if (previous !== undefined) await call('update_home_team', { product_id: home.id, cleaning: { offer_cleans_on_decline: previous } })
    } finally { await release() }
  }
})

test('Today hydrates its agenda and retains the task draft when a background read fails', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const sheet = page.getByTestId('notification-offer')
  await page.addLocatorHandler(sheet, () => sheet.getByTestId('notification-dismiss').click())
  let startClient!: () => void
  const scripts = new Promise<void>(resolve => { startClient = resolve })
  await page.route('**/_nuxt/*.js*', async route => { await scripts; await route.continue() })
  await page.goto(`/dashboard/${tenant.slug}`, { waitUntil: 'commit' })
  const title = page.getByTestId('today-title')
  const serverTitle = await title.elementHandle({ timeout: 10000 }).finally(startClient)
  await waitForNuxtHydration(page)
  const add = page.getByTestId('today-add')
  await add.click()
  const option = page.getByRole('button', { name: 'Add task', exact: true })
  await option.focus()
  await option.press('Escape')
  await expect(option).toHaveCount(0)
  await expect(add).toBeFocused()
  expect(await title.evaluate((current, original) => current === original, serverTitle)).toBe(true)
  await add.press('Enter')
  await option.click()
  const description = page.getByLabel(/^What needs doing/)
  await description.fill('Keep this unsaved task')
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 503, json: { message: 'Agenda unavailable' } }), { times: 1 })
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard/today' && response.status() === 503)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await refresh
  await expect(page.getByText('Agenda unavailable', { exact: true })).toBeAttached()
  await expect(description).toHaveValue('Keep this unsaved task')
  await page.route('**/api/dashboard/today?**', route => route.fulfill({ status: 403, json: { message: 'Workspace access ended' } }), { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByText('Workspace access ended', { exact: true })).toBeVisible()
  await expect(description).toHaveCount(0)
  await expect(title).toHaveCount(0)
})

test('leaving a saved task during readback keeps the new destination', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('agency')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const pagePath = `/dashboard/${tenant.slug}`
  const tasks = `/api/organizations/${tenant.organizationId}/tasks`
  const sheet = page.getByTestId('notification-offer')
  await page.addLocatorHandler(sheet, () => sheet.getByTestId('notification-dismiss').click())
  await open(page, pagePath)
  await page.getByRole('button', { name: 'Add task', exact: true }).click()
  await page.getByLabel(/^What needs doing/).fill('Review outstanding inquiries')
  let release!: () => void
  const delay = new Promise<void>(resolve => { release = resolve })
  const readback = new RegExp(tasks + '/[a-f0-9-]+$')
  await page.route(readback, async route => {
    const saved = await route.fetch()
    await delay
    await route.fulfill({ response: saved })
  })
  const pending = page.waitForRequest(readback)
  const write = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === tasks)
  await page.getByTestId('task-create-submit').click()
  const response = await write
  expect(response.status()).toBe(201)
  const { task } = await response.json()
  try {
    await pending
    await page.goBack()
    await page.getByTestId('today-range-upcoming').click()
    await expect(page).toHaveURL(/[?&]range=upcoming(?:&|$)/)
    const destination = page.url()
    expect(new URL(destination).searchParams.get('range')).toBe('upcoming')
    release()
    await page.unrouteAll({ behavior: 'wait' })
    await expect(page).toHaveURL(destination)
    const persisted = await page.request.get(`${tasks}/${task.id}`)
    expect(persisted.status()).toBe(200)
    const before = await persisted.json()
    expect(before).toMatchObject({ task: { id: task.id, title: 'Review outstanding inquiries', status: 'open' } })

    await page.setViewportSize(PHONE)
    const taskPage = `${pagePath}/tasks/${task.id}`
    await open(page, taskPage)
    await expect(page).toHaveURL(new URL(taskPage, baseURL).href)
    await expect(page.getByTestId('task-title')).toHaveText('Review outstanding inquiries')
    await page.screenshot({ path: testInfo.outputPath('today-standalone-task-destination.png') })

    await open(page, pagePath)
    await page.getByTestId('today-tasks').click()
    const strip = page.getByTestId('tasks-controls')
    const otherTasks = strip.getByTestId('tasks-kind-booking_review')
    const back = page.getByTestId('tasks-back')
    const toggle = page.getByTestId('tasks-search-toggle')
    const search = page.getByTestId('tasks-search')
    const stripOffset = () => strip.evaluate(element => element.scrollLeft)
    await expectPhoneTaskStrip(page, 'full')
    await expect.poll(stripOffset).toBe(0)
    await expect(strip.getByTestId('tasks-today')).toBeInViewport({ ratio: 1 })
    await expect(otherTasks).toBeVisible()
    await expect(otherTasks).not.toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('today-tasks-default-strip-phone.png') })
    const scrollDistance = await strip.evaluate(element => element.scrollWidth - element.clientWidth)
    await strip.hover()
    await page.mouse.wheel(scrollDistance, 0)
    await expect.poll(stripOffset).toBeGreaterThan(0)
    await expect(otherTasks).toBeInViewport({ ratio: 1 })
    await expect(back).toBeInViewport({ ratio: 1 })
    await expect(toggle).toBeInViewport({ ratio: 1 })
    const scrolled = await stripOffset()
    await page.screenshot({ path: testInfo.outputPath('today-tasks-scrolled-strip-phone.png') })
    await otherTasks.click()
    await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
    await expect(otherTasks).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => Math.abs(await stripOffset() - scrolled)).toBeLessThanOrEqual(1)

    const taskCard = page.getByTestId(`today-item:task:${task.id}`)
    const firstTask = page.getByTestId(/^today-item:task:/).first()
    const markDone = page.getByTestId(`today-item-done:task:${task.id}`)
    const openTask = page.getByTestId(`open:task:${task.id}`)
    const tasksPath = `${pagePath}?view=tasks&range=today&kind=booking_review%2Ccustom`
    const expectTaskUrl = async (path: string) => {
      // Vue and URLSearchParams serialize commas and the order of q and search differently.
      const expected = new URL(path, baseURL)
      expected.searchParams.sort()
      await expect(page).toHaveURL(url => {
        const actual = new URL(url)
        actual.searchParams.sort()
        return actual.href === expected.href
      })
    }
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toHaveAccessibleName(platformText('en', 'cms.search_tasks'))
    await expect(search).toHaveCount(0)
    await expect(openTask).toHaveAttribute('href', `${tasksPath}&task_id=${task.id}`)
    await expect(taskCard).toBeInViewport()
    await expect(markDone).toHaveAccessibleName(platformText('en', 'cms_metadata.today.mark_as_done'))
    await page.screenshot({ path: testInfo.outputPath('today-tasks-empty-search-phone.png') })
    const closedCardTop = await taskCard.evaluate(card => card.getBoundingClientRect().top)
    const firstTaskPosition = () => firstTask.evaluate(card => ({
      id: card.getAttribute('data-testid'), left: card.getBoundingClientRect().left,
    }))
    const beforeSearch = await firstTaskPosition()
    await toggle.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toHaveAccessibleName(platformText('en', 'cms.close_search'))
    await expectPhoneTaskStrip(page, 'full', true)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect.poll(() => new URL(page.url()).searchParams.get('search')).toBe('1')
    await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByTestId('tasks-today')).toHaveAttribute('aria-selected', 'true')
    const searchHeight = (await search.boundingBox())!.height
    await expect.poll(() => taskCard.evaluate(card => card.getBoundingClientRect().top)).toBeGreaterThanOrEqual(closedCardTop + searchHeight)
    await expect.poll(firstTaskPosition).toEqual(beforeSearch)
    await page.screenshot({ path: testInfo.outputPath('today-tasks-empty-focused-search-phone.png') })
    await search.press('Escape')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toBeFocused()
    await expect(search).toHaveCount(0)
    await expectPhoneTaskStrip(page, 'full')
    await expect.poll(() => new URL(page.url()).searchParams.get('search')).toBeNull()
    await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByTestId('tasks-today')).toHaveAttribute('aria-selected', 'true')
    await expect(otherTasks).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => Math.abs(await stripOffset() - scrolled)).toBeLessThanOrEqual(1)
    await toggle.click()
    await expect(search).toBeFocused()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toBeFocused()
    await expect(search).toHaveCount(0)
    await toggle.click()
    await expect(search).toBeFocused()
    const emptySearchPath = `${tasksPath}&search=1`
    const emptySearchDetailPath = `${emptySearchPath}&task_id=${task.id}`
    await expect(openTask).toHaveAttribute('href', emptySearchDetailPath)
    await expect(search).toHaveValue('')
    await openTask.click()
    await expectTaskUrl(emptySearchDetailPath)
    await expect(page.getByTestId('task-title')).toHaveText(before.task.title)
    await page.getByTestId('task-back').click()
    await expectTaskUrl(emptySearchPath)
    await expectPhoneTaskStrip(page, 'full', true)
    await expect(search).toHaveValue('')
    await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByTestId('tasks-today')).toHaveAttribute('aria-selected', 'true')

    await search.fill('unlisted task search')
    await expect(page.getByTestId('tasks-empty-text')).toBeVisible()
    await expect(openTask).toHaveCount(0)

    await search.clear()
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBeNull()
    await expect(openTask).toHaveAttribute('href', emptySearchDetailPath)
    await expect(openTask).toBeVisible()
    await expect(search).toHaveValue('')
    await expect(search).toBeFocused()

    await search.fill('out')
    await expect(openTask).toHaveAttribute('href', `${tasksPath}&q=out&search=1&task_id=${task.id}`)
    await expect(openTask).toBeVisible()
    await expect(search).toBeFocused()
    await page.keyboard.type('standing')
    const searchPath = `${tasksPath}&q=outstanding&search=1`
    const detailPath = `${searchPath}&task_id=${task.id}`
    const expectFilteredTasks = async () => {
      await expectTaskUrl(searchPath)
      await expect(search).toHaveValue('outstanding')
      await expectPhoneTaskStrip(page, 'full', true)
      await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
      await expect(strip.getByTestId('tasks-today')).toHaveAttribute('aria-selected', 'true')
      await expect(openTask).toBeVisible()
    }
    await expect(search).toHaveValue('outstanding')
    await expect(openTask).toHaveAttribute('href', detailPath)
    await expect(search).toBeFocused()
    await page.screenshot({ path: testInfo.outputPath('today-tasks-focused-search-phone.png') })
    await openTask.click()
    await expectTaskUrl(detailPath)
    await expect(page.getByTestId('task-title')).toHaveText(before.task.title)
    await page.getByTestId('task-back').click()
    await expectFilteredTasks()
    const tasksBody = page.getByTestId('tasks-body')
    await expect(taskCard).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('today-tasks-search-phone.png'), fullPage: true,
      mask: [tasksBody.locator(`[data-testid^="today-item:task:"]:not([data-testid="today-item:task:${task.id}"])`)] })

    const reloaded = await page.reload()
    expect(reloaded?.status()).toBe(200)
    await waitForNuxtHydration(page)
    await expectFilteredTasks()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    // The server renders the field before the signed-in dashboard accepts input.
    await search.click()
    await expect(search).toBeFocused()
    await search.press('Escape')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toBeFocused()
    await expect(search).toHaveCount(0)
    await expectPhoneTaskStrip(page, 'full')
    await expect(otherTasks).toHaveAttribute('aria-selected', 'true')
    await expect(strip.getByTestId('tasks-today')).toHaveAttribute('aria-selected', 'true')
    await expectTaskUrl(tasksPath)
    await expect(openTask).toHaveAttribute('href', `${tasksPath}&task_id=${task.id}`)
    await toggle.click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await search.fill('outstanding')
    await expectFilteredTasks()
    await back.click()
    await expect(page).toHaveURL(new URL(pagePath, baseURL).href)
    await page.getByTestId('today-count-task').click()
    await expect(page).toHaveURL(new URL(`${pagePath}?category=task`, baseURL).href)
    await expectPhoneTaskStrip(page)
    await expect(markDone).toBeVisible()
    await openTask.click()
    await expect(page).toHaveURL(new URL(`${pagePath}?category=task&task_id=${task.id}`, baseURL).href)
    await expect(page.getByTestId('task-title')).toHaveText(before.task.title)
    await expect(page.getByTestId('task-done')).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('today-task-detail-phone.png') })
    await page.getByTestId('task-back').click()
    await expect(page).toHaveURL(new URL(`${pagePath}?category=task`, baseURL).href)
    await expect(markDone).toBeVisible()
    const after = await page.request.get(`${tasks}/${task.id}`)
    expect(after.status()).toBe(200)
    await expect(after.json()).resolves.toEqual(before)
  } finally {
    release()
    const done = await page.request.post(`${tasks}/${task.id}/complete`, { data: {} })
    expect(done.status()).toBe(200)
    const completed = await page.request.get(`${tasks}/${task.id}`)
    expect(completed.status()).toBe(200)
    await expect(completed.json()).resolves.toMatchObject({ task: { id: task.id, status: 'done' } })
  }
})

test('All Homes reads visible dates and returns to Cabin 64 after opening its stay', async ({ page, baseURL }, testInfo) => {
  const tenant = seededTenant('lodging')
  await dismissPreviewToolbar(page)
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const cabin = tenant.products['cabin-64']
  if (!cabin) throw new Error('The lodging fixture is missing Cabin 64')
  const path = `/dashboard/${tenant.slug}/calendar`
  const reads: Array<{ from: string; to: string; days: number; bytes: number; timing: string | null }> = []
  const errors: string[] = []
  const frameTimings: Array<{ axis: 'vertical' | 'horizontal'; frames: number; p95_ms: number | null; max_ms: number | null; intervals_ms: number[] }> = []
  const viewport: { width?: number; visibleDays?: number; top?: number; before?: { x: number; y: number }; after?: { x: number; y: number } } = {}
  page.on('pageerror', error => errors.push(error.message))
  async function measureFrames<T>(axis: 'vertical' | 'horizontal', gesture: () => Promise<T>): Promise<T> {
    await page.evaluate(async () => {
      const state = { id: 0, timestamps: [] as number[] }
      Object.defineProperty(window, '__calendarAcceptanceFrames', { value: state, configurable: true })
      await new Promise<void>(resolve => {
        const frame = (timestamp: number) => {
          state.timestamps.push(timestamp)
          state.id = requestAnimationFrame(frame)
          resolve()
        }
        state.id = requestAnimationFrame(frame)
      })
    })
    try {
      return await gesture()
    } finally {
      const timestamps = await page.evaluate(async () => {
        const state = (window as unknown as { __calendarAcceptanceFrames: { id: number; timestamps: number[] } }).__calendarAcceptanceFrames
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        cancelAnimationFrame(state.id)
        Reflect.deleteProperty(window, '__calendarAcceptanceFrames')
        return state.timestamps
      })
      const intervals = timestamps.slice(1).map((timestamp, index) => Number((timestamp - timestamps[index]!).toFixed(2)))
      const ordered = [...intervals].sort((left, right) => left - right)
      frameTimings.push({ axis, frames: intervals.length, p95_ms: ordered[Math.ceil(ordered.length * 0.95) - 1] ?? null,
        max_ms: ordered.at(-1) ?? null, intervals_ms: intervals })
    }
  }
  const isInventory = (response: import('@playwright/test').Response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/dashboard/bookings/calendar' && url.searchParams.get('unit') === 'nights'
  }
  async function read(response: import('@playwright/test').Response) {
    const url = new URL(response.url())
    const from = url.searchParams.get('from')
    const to = url.searchParams.get('to')
    expect(response.status(), await response.text()).toBe(200)
    expect(url.searchParams.get('org')).toBe(tenant.slug)
    expect(url.searchParams.has('include_homes')).toBe(false)
    expect(url.searchParams.has('product_id')).toBe(false)
    if (!from || !to) throw new Error('The viewport request did not specify both dates')
    const body = await response.body()
    const payload = homeCalendarWindowSchema.parse(JSON.parse(body.toString()))
    expect([payload.from, payload.to]).toEqual([from, to])
    const days = calendarDayOffset(from, to)
    expect(days).toBeGreaterThan(0)
    expect(payload.homes).toHaveLength(64)
    const exactDates = Array.from({ length: days }, (_, index) => addLocalDays(from, index))
    for (const { nights } of payload.homes) expect(nights.map(night => night.date)).toEqual(exactDates)
    reads.push({ from, to, days, bytes: body.length, timing: await response.headerValue('server-timing') })
    return { from, to, days, payload }
  }

  const requested: Array<{ from: string; to: string }> = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/dashboard/bookings/calendar' && url.searchParams.get('unit') === 'nights') {
      requested.push({ from: url.searchParams.get('from') ?? '', to: url.searchParams.get('to') ?? '' })
    }
  })

  await page.setViewportSize(WIDE)
  const horizontal = page.getByTestId('all-homes-date-scroll')
  const vertical = page.getByTestId('all-homes-grid')
  try {
    const [openingResponse] = await Promise.all([page.waitForResponse(isInventory), open(page, path)])
    const opening = await read(openingResponse)
    await expect(page.getByRole('button', { name: 'Cabin 01', exact: true })).toBeInViewport()
    const firstHome = opening.payload.homes.find(row => row.home.product_id === tenant.products['cabin-01']?.id)
    const pricedNight = firstHome?.nights.find(night => night.available && !night.booking_id && night.price_minor !== null)
    if (!firstHome || pricedNight?.price_minor == null) throw new Error('Cabin 01 has no priced available night in the opening window')
    const price = opening.payload.price_labels[firstHome.home.currency]?.[pricedNight.price_minor]
    if (!price) throw new Error('The inventory is missing the displayed nightly price')
    const cell = vertical.getByTestId(`night-${firstHome.home.product_id}-${pricedNight.date}`)
    await expect(cell).toContainText(price.visible)
    expect(await cell.getAttribute('aria-label')).toContain(price.spoken)
    const width = await horizontal.evaluate(element => element.clientWidth)
    const { day_column_width: dayWidth, home_column_width: homeWidth, row_height: rowHeight } = opening.payload.presentation
    const visibleDays = Math.ceil((width - Math.min(homeWidth, Math.floor(width * 0.44))) / dayWidth)
    viewport.width = width
    viewport.visibleDays = visibleDays
    expect(opening.days).toBe(visibleDays)
    expect(opening.days).toBeLessThan(31)

    const gridBox = await horizontal.boundingBox()
    if (!gridBox) throw new Error('The calendar scroller did not have a visible viewport')
    await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + gridBox.height / 2)
    await measureFrames('vertical', async () => {
      await page.mouse.wheel(0, 6_000)
      await expect(page.getByRole('button', { name: 'Cabin 64', exact: true })).toBeInViewport()
    })
    const original = await vertical.evaluate(element => element.scrollTop)
    viewport.top = original
    expect(original).toBeGreaterThan(0)
    // After the visible dates, one page beyond each side is read before it scrolls into view.
    await expect.poll(() => requested.some(entry => entry.from === opening.to)).toBe(true)
    const startX = await horizontal.evaluate(element => element.scrollLeft)
    const requestsBeforeScroll = requested.length
    await measureFrames('horizontal', async () => {
      await page.mouse.wheel(dayWidth * 2 + 1, 0)
      await expect.poll(() => horizontal.evaluate(element => element.scrollLeft)).toBeGreaterThan(startX)
      const entering = vertical.getByTestId(`night-${firstHome.home.product_id}-${addLocalDays(opening.to, 1)}`)
      await expect(entering).not.toHaveText('…')
    })
    const entered = addLocalDays(opening.to, 1)
    expect(requested.slice(requestsBeforeScroll).filter(entry => entry.from <= entered && entered < entry.to)).toEqual([])

    const june = opening.payload.bookings.find(stay => stay.product_id === cabin.id && stay.guest_name === 'June Park')
    if (!june?.to) throw new Error('The signed Calendar data did not authorize the Cabin 64 reservation')
    const stay = vertical.getByRole('button', { name: /^Cabin 64,.*June Park/ })
    await expect(stay).toBeInViewport()
    await page.screenshot({ path: testInfo.outputPath('calendar-cabin64.png') })
    const before = await stay.boundingBox()
    if (!before) throw new Error('The Cabin 64 reservation had no visible position')
    viewport.before = { x: before.x, y: before.y }
    await stay.click()
    await expect(page).toHaveURL(june.to)
    await expect(page.getByTestId('reservation-panel').getByRole('heading', { name: cabin.name, exact: true })).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(path)
    await expect(stay).toBeInViewport()
    const after = await stay.boundingBox()
    if (!after) throw new Error('The Cabin 64 reservation did not return to its visible position')
    viewport.after = { x: after.x, y: after.y }
    expect(Math.abs(after.x - before.x)).toBeLessThan(dayWidth)
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(rowHeight)
    await page.screenshot({ path: testInfo.outputPath('calendar-cabin64-after-back.png') })

    // Bring June's entire stay into view so its last night differs from the date shown on the bar.
    await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + gridBox.height / 2)
    await page.mouse.wheel(-3 * dayWidth, 0)
    const adjacentHome = tenant.products['cabin-63']
    if (!adjacentHome) throw new Error('The lodging fixture is missing Cabin 63')
    const nightInCabin63 = (date: string) => vertical.getByTestId(`night-${adjacentHome.id}-${date}`)
    await expect(nightInCabin63(june.check_in_date)).toBeInViewport()
    const lastNight = addLocalDays(june.check_out_date, -1)
    const fromCell = nightInCabin63(lastNight)
    await fromCell.press('ArrowDown')
    await expect(stay).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(fromCell).toBeFocused()

    await page.keyboard.press('Shift+ArrowLeft')
    await expect(nightInCabin63(addLocalDays(lastNight, -1))).toBeFocused()
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(page.getByText(`${addLocalDays(lastNight, -2)} – ${lastNight}`, { exact: true })).toBeVisible()

    const niran = opening.payload.bookings.find(stay => stay.product_id === tenant.products['cabin-02']?.id && stay.guest_name === 'Niran Chai')
    if (!niran) throw new Error('The signed calendar did not include the overlapping Cabin 02 stay')
    const listBookings = async (selection: Record<string, string>): Promise<Array<{ booking_id: string; product_id: string }>> => {
      const response = await page.request.get('/api/dashboard/bookings', { params: {
        org: tenant.slug, unit: 'nights', from: june.check_in_date, to: june.check_out_date, ...selection,
      } })
      expect(response.status()).toBe(200)
      return (await response.json()).bookings
    }
    const singleHome = await listBookings({ product_id: cabin.id })
    expect(singleHome).toHaveLength(1)
    expect(singleHome[0]).toMatchObject({ booking_id: june.booking_id, product_id: cabin.id })
    expect(await listBookings({ product_ids: JSON.stringify([cabin.id]) })).toEqual(singleHome)
    const bothHomes = await listBookings({ product_ids: JSON.stringify([cabin.id, niran.product_id]) })
    expect(bothHomes.map(stay => stay.booking_id).sort()).toEqual([june.booking_id, niran.booking_id].sort())

    const cabinInventory = opening.payload.homes.find(row => row.home.product_id === cabin.id)
    if (!cabinInventory?.night_editor) throw new Error('The signed calendar did not authorize editing Cabin 64')
    const cabinToday = localDateAt(new Date(), cabinInventory.home.timezone)
    const pastRange = { from: addLocalDays(cabinToday, -1), to: cabinToday }
    const readback = cabinInventory.night_editor.readback
    async function readPastNight() {
      const response = await page.request.get(readback, { params: pastRange })
      expect(response.status()).toBe(200)
      const inventory = homeCalendarWindowSchema.pick({ homes: true }).parse(await response.json())
      expect(inventory.homes.map(row => row.home.product_id)).toEqual([cabin.id])
      const night = inventory.homes[0]?.nights.find(night => night.date === pastRange.from)
      if (!night) throw new Error('The signed calendar did not return the past night')
      return { available: night.available, closed: night.closed, price_minor: night.price_minor }
    }
    const beforeRejectedWrite = await readPastNight()
    const staleWrite = await page.request.put(cabinInventory.night_editor.path, {
      data: { ...pastRange, closed: !beforeRejectedWrite.closed },
    })
    expect(staleWrite.status(), await staleWrite.text()).toBe(422)
    expect((await staleWrite.json()).data.code).toBe('STAY_NIGHT_IN_PAST')
    expect(await readPastNight()).toEqual(beforeRejectedWrite)

    const search = page.getByRole('textbox', { name: 'Search', exact: true })
    await search.fill('June Park')
    const result = page.getByTestId('calendar-booking-result-' + june.booking_id)
    await expect(result).toContainText('June Park')
    await expect(page).toHaveURL(url => url.searchParams.get('q') === 'June Park')
    await result.click()
    await expect(page).toHaveURL(june.to)
    await page.goBack()
    await expect(search).toHaveValue('')
    await expect(page).toHaveURL(url => url.pathname === path && !url.searchParams.has('q') && url.searchParams.get('date') === june.check_in_date)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize(PHONE)
    await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeVisible()
    await expect(vertical.getByRole('button', { name: 'Cabin 64', exact: true })).toBeInViewport()
    await expect(page.getByRole('button', { name: 'View: Homes', exact: true })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('calendar-shared-header-compact.png') })
    const currentMonth = june.check_in_date.slice(0, 7)
    const nextMonth = addLocalDays(currentMonth + '-01', 31).slice(0, 7)
    const monthLabel = (month: string, monthStyle: 'short' | 'long', year?: 'numeric') =>
      new Intl.DateTimeFormat('en', { month: monthStyle, year, timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'))
    await page.getByRole('button', { name: monthLabel(currentMonth, 'long', 'numeric'), exact: true }).click()
    if (nextMonth.slice(0, 4) !== currentMonth.slice(0, 4)) await page.getByRole('button', { name: 'Next year', exact: true }).click()
    await page.getByRole('button', { name: monthLabel(nextMonth, 'short'), exact: true }).click()
    await expect(page.getByRole('button', { name: monthLabel(nextMonth, 'long', 'numeric'), exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'View', exact: true }).click()
    await expect(page.getByRole('button', { name: 'All homes', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Bookings', exact: true }).click()
    await expect(page).toHaveURL(url => url.pathname === path && url.searchParams.get('view') === 'list' && url.searchParams.get('month') === nextMonth)
    expect(errors).toEqual([])
  } finally {
    await testInfo.attach('calendar-viewport-reads.json', {
      body: JSON.stringify({ reads, viewport, frameTimings, errors }, null, 2), contentType: 'application/json',
    })
  }
})

test.describe('dashboard pane hierarchy', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await dismissPreviewToolbar(page)
    await loginAs(page.request, baseURL!)
  })

  test('Account links open the same notification controls in the browser and the signed document', async ({ page }) => {
    await page.setViewportSize(PHONE)
    const read = async (endpoint: string) => {
      const result = await page.request.get(endpoint)
      expect(result.status(), await result.text()).toBe(200)
      expect(result.headers()['x-d1-batch-count']).toBe('1')
      return await result.json() as CatalogScreenDocument
    }
    const account = await read(`/api/account/screen?${new URLSearchParams({ path: ACCOUNT_SETTINGS_DESTINATION.to })}`)
    const notifications = account.rows.find(row => row.id === 'notifications')
    if (!notifications?.document || !notifications.to) throw new Error('Account did not publish its Notifications document')
    const index = await read(notifications.document.endpoint)
    const security = index.rows.find(row => row.id === 'account_security')
    if (!security?.document || !security.to) throw new Error('Notifications did not publish its Account and security document')
    const category = await read(security.document.endpoint)
    expect(category.fields.map(field => field.key)).toEqual(['email', 'whatsapp', 'push'])

    await open(page, ACCOUNT_SETTINGS_DESTINATION.to)
    await page.locator(`a[href="${notifications.to}"]`).click()
    await page.locator(`a[href="${security.to}"]`).click()
    const leaf = page.locator('[id="dashboard-panel-account-notification-category"]')
    await expect(leaf.getByRole('heading', { name: category.title })).toBeVisible()
    for (const field of category.fields) {
      const control = leaf.getByRole('switch', { name: field.label })
      await expect(control).toBeChecked({ checked: field.value === 'true' })
      if (field.disabled) await expect(control).toBeDisabled()
      else await expect(control).toBeEnabled()
    }
  })

  test('website booking controls follow consultation choices rather than the service vertical', async ({ page }) => {
    const organizations = await page.request.get('/api/auth/organization/list')
    expect(organizations.status(), await organizations.text()).toBe(200)
    const platform = ((await organizations.json()) as Array<{ id: string; slug: string }>).find(row => row.id === seed().platformOrganizationId)
    expect(platform).toBeDefined()
    if (!platform) throw new Error('The seeded platform workspace was not returned')
    await page.setViewportSize(WIDE)
    for (const [slug, legal] of [[platform.slug, false], [seededTenant('legal').slug, true]] as const) {
      const response = await page.request.get(`/api/dashboard/settings?org=${slug}&view=website`)
      expect(response.status(), await response.text()).toBe(200)
      const { settings } = await response.json()
      expect(settings.display.booking_title).toBe(legal ? 'Consultation settings' : 'Booking settings')
      if (legal) expect(settings.consultation_choices.length).toBeGreaterThan(0)
      else expect(settings.consultation_choices).toBeNull()
      await open(page, `/dashboard/${slug}/website/booking`)
      const panel = page.locator('[id$="organization-website-booking"]')
      await expect(panel.getByRole('heading', { name: settings.display.booking_title, exact: true })).toBeVisible()
      await expect(panel.getByRole('button', { name: 'Save', exact: true })).toHaveCount(legal ? 1 : 0)
      await expect(panel.getByRole('radio')).toHaveCount(legal ? settings.consultation_choices.length : 0)
      await expect(panel.getByTestId('booking-intake-questions-link')).toHaveAttribute('href', `/dashboard/${slug}/website/inquiry-form`)
    }
  })

  test('a phone opens menu categories from the shared dish catalog without a second catalog read', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/products/menu`)
    const category = page.locator('a[href*="/products/menu/"]').filter({ hasText: 'Pizzas' }).first()
    await expect(category).toBeVisible()
    const catalogReads: string[] = []
    page.on('request', request => {
      if (new URL(request.url()).pathname === `/api/editor/organizations/${tenant.organizationId}/products`) catalogReads.push(request.url())
    })
    const started = Date.now()
    await category.click()
    const section = page.locator('#dashboard-panel-menu-section')
    await expect(section.getByRole('heading', { name: 'Pizzas', exact: true })).toBeVisible()
    await expect(section.getByRole('link').filter({ hasText: 'Margherita' })).toBeVisible()
    await expect(section.getByRole('link').filter({ hasText: 'Pepperoni' })).toBeVisible()
    expect(catalogReads).toEqual([])
    await testInfo.attach('menu-navigation-timing', { body: JSON.stringify({ viewport: PHONE, elapsed_ms: Date.now() - started, catalog_reads: catalogReads }), contentType: 'application/json' })
  })

  test('a phone moves a dish through the initially opened Move dialog', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      const endpoint = `/api/editor/organizations/${tenant.organizationId}`
      const read = async () => {
        const response = await page.request.get(`${endpoint}/products?include=collections`)
        expect(response.status(), await response.text()).toBe(200)
        return response.json() as Promise<{ products: CatalogProduct[]; collections: Array<{ id: string; name: string }> }>
      }
      const members = (catalog: Awaited<ReturnType<typeof read>>, id: string) => catalog.products.flatMap(product => {
        const membership = product.collections.find(row => row.collection_id === id)
        return membership ? [{ id: product.id, order: membership.sort_order }] : []
      }).sort((a, b) => a.order - b.order).map(row => row.id)
      const before = await read()
      const source = before.collections.find(row => row.name === 'Pizzas')!
      const target = before.collections.find(row => row.name === 'Starters')!
      const dish = before.products.find(row => row.name === 'Margherita')!
      try {
        await page.setViewportSize(PHONE)
        await open(page, `/dashboard/${tenant.slug}/products/menu/${source.id}?kind=dish`)
        const section = page.locator('#dashboard-panel-menu-section')
        await section.getByTestId('list-editor-toggle').click()
        await section.getByRole('checkbox', { name: 'Select Margherita', exact: true }).check()
        await section.getByTestId('product-move-open').click()
        const dialog = page.getByRole('dialog', { name: 'Move item', exact: true })
        await dialog.getByRole('radio', { name: /Starters/ }).check()
        await dialog.getByRole('button', { name: 'Move', exact: true }).click()
        await expect(dialog).not.toBeVisible()
        const after = await read()
        expect(members(after, source.id)).toEqual(members(before, source.id).filter(id => id !== dish.id))
        expect(members(after, target.id)).toEqual([...members(before, target.id), dish.id])
      } finally {
        const current = await read()
        for (const collection of [source, target]) {
          const restored = await page.request.put(`${endpoint}/collections/${collection.id}/products`, { data: { product_ids: members(before, collection.id), expected_product_ids: members(current, collection.id) } })
          expect(restored.status(), await restored.text()).toBe(200)
        }
        const restored = await read()
        for (const collection of [source, target]) expect(members(restored, collection.id)).toEqual(members(before, collection.id))
      }
    } finally { await release() }
  })

  test('a phone opens its sole location and moves between days across a month boundary', async ({ page }, testInfo) => {
    const tenant = seededTenant('legal')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/calendar/2026-11-30?view=month`)
    const day = page.locator('#dashboard-panel-calendar-day')
    await expect(day.getByText('Raleigh Office', { exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('location_id')).toBeNull()
    await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    const scope = new URL(page.url()).searchParams.get('location_id')
    await day.getByRole('link', { name: 'Next day', exact: true }).click()
    await expect(day.getByRole('heading', { name: 'Tuesday, December 1', exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('location_id')).toBe(scope)
    await day.getByRole('link', { name: 'Previous day', exact: true }).click()
    await expect(day.getByRole('heading', { name: 'Monday, November 30', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('calendar-phone.png'), fullPage: true })
  })

  test('a location change removes the previous availability action while the new location loads', async ({ page }) => {
    const tenant = seededTenant('restaurant')
    const response = await page.request.get(`/api/dashboard/locations?org=${tenant.slug}&organization=true`)
    expect(response.status(), await response.text()).toBe(200)
    const { locations } = await response.json() as { locations: DashboardLocation[] }
    const first = locations.find(location => location.id === tenant.locations.brooklyn!.id)
    const second = locations.find(location => location.id === tenant.locations['west-village']!.id)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) throw new Error('The restaurant’s seeded locations were not returned')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/calendar/2026-11-25?location_id=${first.id}`)
    const day = page.locator('#dashboard-panel-calendar-day')
    await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    let release!: () => void, requested!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const pending = new Promise<void>(resolve => { requested = resolve })
    await page.route('**/api/dashboard/bookings/calendar?*', async route => {
      const query = new URL(route.request().url()).searchParams
      const path = query.get('path')
      if (query.get('view') === 'screen' && path && new URL(path, 'https://dashboard.local').searchParams.get('location_id') === second.id) {
        requested()
        await held
      }
      await route.continue()
    })
    try {
      await day.getByRole('combobox', { name: 'Location', exact: true }).click()
      await page.getByRole('option', { name: second.title, exact: true }).click()
      await pending
      await expect(day.getByRole('button', { name: 'Block date', exact: true })).toHaveCount(0)
      release()
      await expect(day.getByRole('button', { name: 'Block date', exact: true })).toBeVisible()
    } finally { release() }
  })

  test('an empty phone Posts screen offers existing social connections and a first post', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/website`)
    await page.getByTestId('website-posts-featured-card').click()
    await expect(page).toHaveURL(`/dashboard/${tenant.slug}/website/posts`)
    const posts = page.locator('#dashboard-panel-organization-posts')
    await expect(posts.getByRole('heading', { name: 'No posts yet', exact: true })).toBeVisible()
    await expect(posts.getByRole('link', { name: 'Connect Facebook', exact: true })).toBeVisible()
    await expect(posts.getByRole('link', { name: 'Connect Instagram', exact: true })).toBeVisible()
    await expect(posts.getByTestId('posts-empty').getByRole('button', { name: 'Write a post', exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('posts-phone.png'), fullPage: true })
  })

  test('an unconnected business offers optional payment setup without an empty debt warning', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const release = await acquireTenantMutationLock(testInfo, tenant.organizationId)
    try {
      const balances = await page.request.get(`/api/dashboard/payments/unpaid?org=${tenant.slug}`)
      expect(balances.status(), await balances.text()).toBe(200)
      expect(await balances.json()).toEqual({ bookings: [], note: null })
      await page.setViewportSize(PHONE)
      await open(page, `/dashboard/${tenant.slug}/payments`)
      const payments = page.locator('#dashboard-panel-organization-payments')
      await expect(payments.getByRole('link', { name: /Accept online payments/ })).toBeVisible()
      await expect(payments.getByText('Loading payments to collect…', { exact: true })).toHaveCount(0)
      await expect(payments.getByRole('link', { name: /Payments to collect|Unpaid/ })).toHaveCount(0)
      await expect(payments.getByText('Nobody owes you money', { exact: true })).toHaveCount(0)
    } finally { await release() }
  })

  test('automatic messages use the vertical’s words and show an exact hour offset', async ({ page }) => {
    const restaurant = seededTenant('restaurant')
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${restaurant.slug}/messages/automatic/new`)
    const editor = page.locator('#dashboard-panel-new-automatic-message')
    await expect(editor.getByRole('button', { name: 'Tables and experiences', exact: true })).toBeVisible()
    await editor.getByRole('button', { name: 'Timing', exact: true }).click()
    await page.getByPlaceholder('Search timing', { exact: true }).fill('1 hour before')
    await page.getByRole('option', { name: '1 hour before', exact: true }).click()
    await expect(editor.getByText('1 hour before the reservation starts', { exact: true })).toBeVisible()
  })

  test('task creation uses one form and team messaging names its recipients', async ({ page }, testInfo) => {
    const tenant = seededTenant('restaurant')
    const permissionSheet = page.getByTestId('notification-offer')
    await page.addLocatorHandler(permissionSheet, () => permissionSheet.getByTestId('notification-dismiss').click())
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}`)
    await page.getByRole('button', { name: 'Add task', exact: true }).click()
    const task = page.getByRole('dialog', { name: 'Add a task', exact: true })
    await expect(task.getByLabel(/^What needs doing/)).toBeVisible()
    const repair = task.getByRole('switch', { name: 'This task is a repair', exact: true })
    await repair.click()
    await expect(task.getByRole('combobox', { name: /^Where/ })).toBeVisible()
    await expect(task.getByRole('combobox', { name: /^Assigned/ })).toHaveCount(1)
    await repair.click()
    const title = 'Review the guest arrival message ' + testInfo.retry
    await task.getByLabel(/^What needs doing/).fill(title)
    await task.getByTestId('task-create-submit').click()
    const item = page.getByTestId('today-list').getByRole('listitem').filter({ hasText: title })
    await page.setViewportSize(WIDE)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(item).toBeVisible()
      await expect(page.getByTestId('today-website')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`today-cards-${colorScheme}.png`), fullPage: true })
    }
    await item.getByRole('button').click()
    await expect(item).toHaveCount(0)
    await page.setViewportSize(PHONE)
    await open(page, `/dashboard/${tenant.slug}/messages/new`)
    const conversation = page.locator('#dashboard-panel-new-team-conversation')
    await expect(conversation.getByRole('heading', { name: 'Message your team', exact: true })).toBeVisible()
    await expect(conversation.getByText('Start a conversation with someone already on your team. Guest messages appear with their enquiries and bookings.', { exact: true })).toBeVisible()
  })

  // A service is a Product and the page that shows it: Catalog's Add opens the
  // shared creation form, and Create writes both, bound, through one request.
  test('Catalog adds a service with its page through the one Product editor', async ({ page, baseURL, playwright }) => {
    const legal = seededTenant('legal')
    const services = `/dashboard/${legal.slug}`
    const editor = `/api/editor/organizations/${legal.organizationId}`
    await page.setViewportSize(WIDE)
    await page.context().clearCookies()
    await loginAs(page.request, baseURL!, 'user-e2e-ncls-owner')
    const cleanupRequest = await playwright.request.newContext({ baseURL, storageState: await page.request.storageState() })
    let productId: string | undefined
    let pageId: string | null = null
    const failures: unknown[] = []
    try {
      const initialReads: string[] = []
      const watchInitialRead = (request: import('@playwright/test').Request) => {
        const path = new URL(request.url()).pathname
        if (path === '/api/dashboard/context' || path === '/api/dashboard/catalog') initialReads.push(path)
      }
      page.on('request', watchInitialRead)
      const document = await page.goto(`${services}/products`)
      expect(document?.status()).toBe(200)
      expect(document?.headers()['cache-control']).toContain('no-store')
      expect(await document?.text()).toContain('id="dashboard-panel-catalog"')
      await waitForNuxtHydration(page)
      await expectPanes(page, ['catalog'])
      expect(initialReads).toEqual([])
      page.off('request', watchInitialRead)
      await page.locator('#dashboard-panel-catalog').getByTestId('catalog-add').click()
      await expect(page).toHaveURL(`${services}/products/new`)
      const kind = page.locator('#dashboard-panel-product')
      await kind.getByText('Practice area or consultation', { exact: true }).click()
      await expect(kind.getByRole('radio', { name: 'Practice area or consultation', exact: true })).toBeChecked()
      await expect(page).toHaveURL(`${services}/products/new`)
      // The name and introduction are written together before the one commit.
      await expect(page.locator('#dashboard-panel-product').getByRole('heading', { name: 'New practice area', level: 1, exact: true })).toBeVisible()
      await expect(kind.getByRole('button', { name: 'Create practice area', exact: true })).toBeDisabled()
      const name = `E2E Service ${Date.now().toString(36)}`
      const description = 'An authored legal practice introduction supplied during creation.'
      await page.getByRole('textbox', { name: 'Name' }).fill(name)
      await kind.getByRole('textbox', { name: 'Short description', exact: true }).fill(description)
      const created = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products` && response.request().method() === 'POST')
      await kind.getByRole('button', { name: 'Create practice area', exact: true }).click()
      const response = await created
      expect(response.status(), await response.text()).toBe(201)
      const request = response.request().postDataJSON() as { idempotency_key?: string }
      expect(request.idempotency_key).toBeTruthy()
      const createdProduct = (await response.json() as { product: Product }).product
      productId = createdProduct.id
      pageId = createdProduct.page?.id ?? null
      await expect(page).toHaveURL(`${services}/products/${productId}/name`)
      await expectPanes(page, ['product', 'product-name'])
      // Read back through other paths than the one that wrote it.
      const productRead = await page.request.get(`${editor}/products/${productId}`)
      expect(productRead.status(), await productRead.text()).toBe(200)
      const product = (await productRead.json() as { product: Product }).product
      expect(product).toMatchObject({ kind: 'service', active: false, name, description, publications: [{ published: false }], booking: null })
      expect(product.variants).toHaveLength(1)
      expect(product.page).toMatchObject({ title: name })
      expect(product.page?.path).toMatch(/^\/services\/e2e-service-/)
      pageId = product.page!.id
      const bound = (await (await page.request.get(`${editor}/pages/${pageId}`)).json() as { page: { product_id: string | null } }).page
      expect(bound.product_id).toBe(productId)
      const cards = page.getByTestId('legal-editor-cards')
      await expect(page.locator('#dashboard-panel-product').getByRole('heading', { name: 'Legal Services editor', exact: true })).toBeVisible()
      await expect(cards.getByTestId('editor-card-assignment')).toHaveCount(0)
      await expect(cards.getByTestId('editor-card-booking')).toHaveCount(0)
      await expect(cards.getByTestId('editor-card-price')).toHaveCount(0)
      await expect(cards.getByTestId('editor-card-locations')).toHaveCount(0)
      const renamed = `${name} revised`
      const nameLeaf = page.locator('#dashboard-panel-product-name')
      await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
      await expect(cards.getByTestId('editor-card-name')).toContainText(name)
      await expect(cards.getByTestId('editor-card-name')).not.toContainText(renamed)
      const outgoingNameInput = await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).elementHandle()
      expect(outgoingNameInput).not.toBeNull()
      await nameLeaf.getByRole('button', { name: 'Cancel', exact: true }).click()
      // Cancel leaves this pane before the parent automatically opens Name again.
      await outgoingNameInput!.waitForElementState('hidden')
      await expect(page).toHaveURL(`${services}/products/${productId}/name`)
      await expect(nameLeaf.getByRole('textbox', { name: 'Name', exact: true })).toBeVisible()
      await expect(nameLeaf.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name)
      await nameLeaf.getByRole('textbox', { name: 'Name', exact: true }).fill(renamed)
      const renamedResponse = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products/${productId}` && response.request().method() === 'PATCH')
      await nameLeaf.getByRole('button', { name: 'Save', exact: true }).click()
      const renameSaved = await renamedResponse
      expect(renameSaved.status()).toBe(200)
      expect(renameSaved.request().postDataJSON()).toMatchObject({ name: renamed })
      await expect(cards.getByTestId('editor-card-name')).toContainText(renamed)
      const renamedRead = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'get_product', args: { organization_id: seededTenant('legal').organizationId, product_id: productId } })
      expect(renamedRead.status(), await renamedRead.text()).toBe(200)
      expect(mcpData<{ product: Product }>(await renamedRead.json()).product).toMatchObject({ name: renamed, slug: product.slug, page: { id: pageId, path: product.page!.path, title: name } })

      await page.locator('#dashboard-panel-product').getByRole('button', { name: 'Add detail', exact: true }).click()
      await expect(page.getByRole('menuitem', { name: 'Consultation pricing', exact: true })).toHaveAttribute('href', `${services}/products/${productId}/price`)
      await page.getByRole('menuitem', { name: 'Set up consultations', exact: true }).click()
      await expect(page).toHaveURL(`${services}/products/${productId}/booking/enabled`)
      const consultationSetup = page.locator('#dashboard-panel-booking-enabled')
      await expect(consultationSetup.getByRole('switch', { name: 'Use a consultation calendar', exact: true })).not.toBeChecked()
      await expect(consultationSetup.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()

      const officesRead = await page.request.get('/api/dashboard/locations', { params: { org: 'harbor-legal-aid', organization: 'true', status: 'all' } })
      expect(officesRead.status(), await officesRead.text()).toBe(200)
      const officeIndexRead = await officesRead.json()
      expect(officeIndexRead).toMatchObject({ title: 'Offices', can_create: true })
      const office = (officeIndexRead.locations as DashboardLocation[]).find(location => location.status === 'active')
      expect(office, 'the firm has an authored active office').toBeDefined()
      await open(page, `${services}/products/${productId}/name`)
      await page.locator('#dashboard-panel-product').getByRole('button', { name: 'Add detail', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Offices', exact: true }).click()
      await expect(page).toHaveURL(`${services}/products/${productId}/locations`)
      await page.locator('#dashboard-panel-product-locations').getByRole('link', { name: `${office!.title} Not offered here`, exact: true }).click()
      const officeLeaf = page.locator('#dashboard-panel-product-location')
      await officeLeaf.getByRole('switch', { name: 'Show at this office', exact: true }).check()
      await officeLeaf.getByRole('switch', { name: 'Available at this office', exact: true }).check()
      const officeSaved = page.waitForResponse(response => new URL(response.url()).pathname === `${editor}/products/${productId}/locations/${encodeURIComponent(office!.id)}` && response.request().method() === 'PUT')
      await officeLeaf.getByRole('button', { name: 'Save', exact: true }).click()
      expect((await officeSaved).status()).toBe(200)
      const officeReadback = await page.request.get(`${editor}/products/${productId}`)
      expect(officeReadback.status(), await officeReadback.text()).toBe(200)
      expect((await officeReadback.json() as { product: Product }).product.locations).toEqual([{ location_id: office!.id, active: true, published: true }])
      await expect(cards.getByTestId('editor-card-locations')).toContainText(office!.title)

      // The Office hub counts actual assignments even when Legal has no Menu
      // presentation. Compare its complete read with the independent catalog.
      const catalogRead = await page.request.get(`${editor}/products`)
      expect(catalogRead.status(), await catalogRead.text()).toBe(200)
      const officeProducts = (await catalogRead.json() as { products: Product[] }).products.filter(product => product.locations.some(location => location.location_id === office!.id))
      expect(officeProducts.some(product => product.id === productId)).toBe(true)
      const overviewPath = '/api/dashboard/locations'
      await open(page, `${services}/locations`)
      const offices = page.locator('#dashboard-panel-locations')
      await expect(offices.getByRole('link', { name: 'Add office', exact: true })).toHaveAttribute('href', `${services}/locations/new`)
      await offices.getByRole('link', { name: office!.title, exact: true }).click()
      const overviewResponse = await page.request.get(overviewPath, { params: { org: seededTenant('legal').slug, view: 'editor', location_slug: office!.slug } })
      expect(overviewResponse.status(), await overviewResponse.text()).toBe(200)
      expect((await overviewResponse.json() as { catalog: CatalogCounts }).catalog).toEqual(countCatalog(officeProducts))
      const officeIndex = page.locator('#dashboard-panel-location-index')
      await expect(officeIndex.getByRole('heading', { name: office!.title, exact: true })).toBeVisible()
      await expect(officeIndex.getByRole('link', { name: `Name ${office!.title}`, exact: true })).toBeVisible()
      await expect(officeIndex.getByText('Failed to load location overview', { exact: true })).toHaveCount(0)
      await open(page, `${services}/products/${productId}/locations/${office!.id}`)
      await expect(officeLeaf.getByRole('switch', { name: 'Show at this office', exact: true })).toBeChecked()
      await expect(officeLeaf.getByRole('switch', { name: 'Available at this office', exact: true })).toBeChecked()

      await open(page, `${services}/products/${productId}/name`)
      await page.locator('#dashboard-panel-product').getByRole('link', { name: 'View', exact: true }).click()
      const preview = page.getByRole('dialog', { name: 'Legal Services preview', exact: true })
      const frame = preview.getByTestId('content-preview-frame')
      await expect(frame).toHaveAttribute('src', new RegExp(`${product.page!.path.replaceAll('/', '\\/')}\\?preview_token=`))
      const listing = frame.contentFrame().getByRole('heading', { name: renamed, level: 1, exact: true })
      await expect(listing).toBeVisible()
      await expect(preview.getByTestId('preview-share')).toHaveCount(0)
      // The signed preview renders the saved practice area. A visitor without
      // the preview token still cannot load the unpublished page.
      const publicURL = new URL((await frame.getAttribute('src'))!)
      publicURL.searchParams.delete('preview_token')
      const anonymous = await playwright.request.newContext()
      try {
        const response = await readLocalTenant(anonymous, legal.subdomain, publicURL)
        expect(response.status()).toBe(404)
        expect(await response.text()).not.toContain(renamed)
      } finally {
        await anonymous.dispose()
      }
      await preview.getByRole('tab', { name: 'Mobile view', exact: true }).click()
      await expect(page).toHaveURL(url => url.searchParams.get('previewViewport') === 'mobile')
      await expect(frame).toHaveCSS('max-width', '390px')
      await page.setViewportSize(PHONE)
      await expect(listing).toBeVisible()
      await preview.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(preview).toHaveCount(0)
      await page.setViewportSize(WIDE)
      await page.locator('#dashboard-panel-product').getByTestId('dashboard-navbar-back').click()
      await expect(page).toHaveURL(`${services}/products`)
      await expectPanes(page, ['catalog'])
      const catalogService = page.getByTestId('catalog-grid').getByTestId(`selector-item-${productId}`)
      await expect(catalogService).toHaveAttribute('href', `${services}/products/${productId}`)
      await expect(catalogService).toContainText(renamed)
      await expect(catalogService).toContainText('No photo')
      await expect(catalogService).toContainText('No price set')
      await expect(catalogService).toContainText(office!.title)
      // MCP reads the same pair, and the editor URL it hands an agent opens this record.
      const viaMcp = mcpData<{ product: { page: { id: string; path: string } | null; admin_edit_url: string | null } }>(await (await mcpRequest(page.request, baseURL!, {
        method: 'tools/call', toolName: 'get_product', args: { organization_id: seededTenant('legal').organizationId, product_id: productId },
      })).json()).product
      expect(viaMcp.page).toMatchObject({ id: pageId, path: product.page!.path })
      expect(viaMcp.admin_edit_url).toBe(`${services}/products/${productId}`)
      await open(page, viaMcp.admin_edit_url!)
      await expect(page.locator('#dashboard-panel-product')).toContainText(renamed)

      // Its Page content row opens the page in Pages, the one page editor.
      await page.locator('#dashboard-panel-product').getByTestId('editor-card-page').click()
      await expect(page).toHaveURL(new RegExp(`${services}/website/pages/${pageId}`))
      await expect(page.locator('#dashboard-panel-organization-page')).toContainText(name)
    } catch (error) { failures.push(error) }
    finally {
      try {
        if (pageId) {
          const read = await cleanupRequest.get(`${editor}/pages/${pageId}`)
          expect(read.status(), await read.text()).toBe(200)
          const current = (await read.json() as { page: { document: { updated_at: string } } }).page
          const removedPage = await cleanupRequest.delete(`${editor}/pages/${pageId}`, { data: { updated_at: current.document.updated_at } })
          expect(removedPage.status(), await removedPage.text()).toBe(200)
          const removedRead = await cleanupRequest.get(`${editor}/pages/${pageId}`)
          expect(removedRead.status(), await removedRead.text()).toBe(404)
        }
      } catch (error) { failures.push(error) }
      try {
        if (productId) {
          const removed = await cleanupRequest.delete(`${editor}/products/${productId}`)
          expect(removed.status(), await removed.text()).toBe(200)
          const removedRead = await cleanupRequest.get(`${editor}/products/${productId}`)
          expect(removedRead.status(), await removedRead.text()).toBe(404)
        }
      } catch (error) { failures.push(error) }
      try { await cleanupRequest.dispose() }
      catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Legal Product creation or cleanup failed')
  })
})
