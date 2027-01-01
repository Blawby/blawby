import { findE2eAuthFixture } from '../../config/development-auth-fixtures'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { ACCOUNT_NOTIFICATIONS_PATH, ACCOUNT_WORKSPACE_PICKER, accountAvailabilityPath } from '../../shared/account-screen'
import { NOTIFICATION_CATEGORIES } from '../../shared/notification-categories'
import { captureWholePage } from './helpers'
import { authRequestHeaders, loginAs } from './helpers/auth'
import { mcpRequest } from './helpers/mcp'
import { acquireTenantMutationLock } from './helpers/tenant-mutation-lock'
import { seededTenant } from './seed/manifest'
import { resolveDashboardLevels } from '../../shared/dashboard-route'
import { addLocalDays } from '../../utils/timezone'
import { localSql } from './test-env'

test.use({ viewport: { width: 375, height: 900 } })

const account = '/dashboard/account/profile'
const visibleRow = (page: Page, id: string) => page.getByTestId(`catalog-${id}`).filter({ visible: true })
const picture = (page: Page, info: TestInfo, name: string) =>
  page.screenshot({ animations: 'disabled', path: info.outputPath(`menu-parity-${name}-375.png`) })
/** A screen a pull request shows for approval, all of it. */
const wholePicture = (page: Page, info: TestInfo, name: string) => captureWholePage(page, info.outputPath(`menu-parity-${name}-375.png`))
const readSql = async (baseURL: string, command: string) => (await localSql(baseURL, command))[0]!.results

test('account rows open their own notification editors in a workspace session', async ({ page, baseURL }, info) => {
  test.setTimeout(90_000)
  await loginAs(page.request, baseURL!, undefined, seededTenant('lodging').organizationId)
  for (const category of NOTIFICATION_CATEGORIES) {
    await page.goto(account)
    await visibleRow(page, 'notifications').click()
    const row = visibleRow(page, category)
    const to = `${ACCOUNT_NOTIFICATIONS_PATH}/${category}`
    await expect(row).toHaveAttribute('href', to)
    await row.click()
    await expect(page).toHaveURL(to)
    const editor = page.getByRole('dialog')
    for (const name of ['Email', 'WhatsApp', 'Push']) await expect(editor.getByRole('switch', { name, exact: true })).toBeVisible()
    await expect(editor.getByRole('link', { name: 'Add a WhatsApp number' })).toBeVisible()
    const save = editor.getByRole('button', { name: 'Save', exact: true })
    const cancel = editor.getByRole('button', { name: 'Cancel', exact: true })
    await expect(save).toBeDisabled()
    await expect(cancel).toBeInViewport()
    const [left, right] = await Promise.all([cancel.boundingBox(), save.boundingBox()])
    expect(Math.abs(left!.y + left!.height / 2 - right!.y - right!.height / 2)).toBeLessThan(1)
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x)
    await picture(page, info, `notifications-${category}`)
  }
})

test('Profile & availability opens the signed-in member’s public profile', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.goto(account)
  await visibleRow(page, 'calendar').click()
  const availability = accountAvailabilityPath(tenant.organizationId)
  await expect(page).toHaveURL(availability)
  const profile = visibleRow(page, 'profile')
  await expect(profile).toHaveAttribute('href', `${availability}/profile`)
  await profile.click()
  await expect(page).toHaveURL(`${availability}/profile`)
  await expect(page.getByRole('heading', { name: 'Public profile', exact: true })).toBeVisible()
  await expect(page.getByTestId('profile-stat-card')).toBeVisible()
  await page.getByRole('link', { name: 'Edit', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Name', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog').getByRole('switch', { name: 'Publish profile', exact: true })).toBeVisible()
  await picture(page, info, 'public-profile')
})

test('location settings open translations and saved forms wait for valid edits', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const location = `/dashboard/${tenant.slug}/locations/${tenant.locations.cove!.slug}`
  await page.goto(`${location}/settings`)
  const languages = visibleRow(page, 'languages')
  await expect(languages).toContainText('Translate the name, description and address')
  await picture(page, info, 'location-settings')
  await languages.click()
  const sheet = page.getByTestId('translation-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('combobox')).toBeVisible()
  await picture(page, info, 'location-translations')

  await page.goto(`${location}/name`)
  const save = page.getByTestId('catalog-save').filter({ visible: true })
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  const initial = await name.inputValue()
  await expect(save).toBeDisabled()
  await name.fill('')
  await expect(save).toBeDisabled()
  await name.fill(initial + ' test')
  await expect(save).toBeEnabled()
  await name.fill(initial)
  await expect(save).toBeDisabled()
  await picture(page, info, 'location-name')

  await page.goto(`${location}/settings/status`)
  await expect(save).toBeDisabled()
  await page.getByRole('radio', { name: /Draft/ }).click()
  await expect(save).toBeEnabled()
  await page.getByRole('radio', { name: /Published/ }).click()
  await expect(save).toBeDisabled()
  await picture(page, info, 'location-status')
})

test('location weekday switch draws both pieces in light and dark mode', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.goto(`/dashboard/${tenant.slug}/locations/${tenant.locations.cove!.slug}/hours/monday`)
    const toggle = page.getByRole('switch', { name: 'Open', exact: true })
    await expect(toggle).toBeChecked()
    const paint = await Promise.all(['switch-track', 'switch-thumb'].map(part => toggle.getByTestId(part).evaluate(node =>
      ({ width: node.getBoundingClientRect().width, color: getComputedStyle(node).backgroundColor }))))
    expect(paint.map(part => part.width)).toEqual([40, 18])
    expect(paint[0]!.color).not.toBe('rgba(0, 0, 0, 0)')
    expect(paint[0]!.color).not.toBe(paint[1]!.color)
    await picture(page, info, `location-monday-${colorScheme}`)
    await toggle.click()
    await expect(page.getByRole('switch', { name: 'Closed', exact: true })).not.toBeChecked()
  }
})

test('agreement details insert at the selection and update the character count', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-64']!
  const index = `/dashboard/${tenant.slug}/products/${home.id}/agreement`
  const template = `/api/editor/organizations/${tenant.organizationId}/products/${home.id}/agreement-template`
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  try {
    const initial = await page.request.get(template)
    expect(initial.status()).toBe(200)
    const original = await initial.json() as { text: string | null }
    // Saving a template replaces an uploaded PDF (a listing has one agreement), so this writes only to a home that holds none: its upload field is empty.
    const pdf = await page.request.get(resolveDashboardLevels(`${index}/pdf`).at(-1)!.documentPath)
    expect(pdf.status()).toBe(200)
    expect((await pdf.json()).fields.find((field: { key: string }) => field.key === 'asset_id')!.value).toBe('')
    await writeTemplate(page, info, index, template, original)
  } finally {
    await release()
  }
})

async function writeTemplate(page: Page, info: TestInfo, index: string, template: string, original: { text: string | null }) {
  try {
    await page.goto(`${index}/template`)
    const editor = page.getByRole('textbox', { name: 'Write your template', exact: true })
    await expect(editor).toBeEditable()
    // The host clicks into the field, selects its text and types over it. Playwright's fill focuses from script and replaces a range spanning the editor's root,
    // after which ProseMirror (TipTap with none of this app's code) no longer reads the keyboard's caret moves.
    await editor.click()
    await editor.press('ControlOrMeta+a')
    await editor.pressSequentially('Hi there')
    await editor.press('Home')
    await editor.press('ArrowRight')
    await editor.press('ArrowRight')
    await page.getByRole('button', { name: 'Add details', exact: true }).click()
    const details = page.getByRole('dialog', { name: 'Add details', exact: true })
    await expect(details.getByRole('heading', { level: 3 })).toHaveText(['Tenant information', 'Booking information', 'Home information'])
    await details.getByRole('button', { name: 'Tenant name', exact: true }).click()
    await details.getByRole('button', { name: 'Done', exact: true }).click()
    // The variable is a chip named by its label inside the text, where the caret was; the template stores its token.
    const wording = 'Hi{{client_name}} there'
    await expect(editor).toHaveText('HiTenant name there')
    await expect(editor.locator('[data-variable="{{client_name}}"]')).toHaveText('Tenant name')
    await expect(page.getByText(`${wording.length} / 20,000`, { exact: true })).toBeVisible()
    await expect(page.getByText(/\{\{/)).toHaveCount(0)
    await picture(page, info, 'agreement-template')
    const sent = page.waitForResponse(response => response.request().method() === 'PUT' && new URL(response.url()).pathname === template)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    expect((await sent).status()).toBe(200)
    await expect(page).toHaveURL(index)
    const stored = await page.request.get(template)
    expect(stored.status()).toBe(200)
    expect(await stored.json()).toEqual({ text: wording })

    await page.goto(`${index}/template`)
    await expect(editor).toHaveText('HiTenant name there')
    // A known token typed out whole becomes its chip as its last brace is typed.
    await editor.press('End')
    await editor.pressSequentially(' {{client_name}}')
    await expect(editor.locator('[data-variable="{{client_name}}"]')).toHaveCount(2)
    await expect(editor).toHaveText('HiTenant name there Tenant name')
    await expect(page.getByText(`${'Hi{{client_name}} there {{client_name}}'.length} / 20,000`, { exact: true })).toBeVisible()
    await editor.fill('x'.repeat(20_000))
    await editor.press('End')
    await page.getByRole('button', { name: 'Add details', exact: true }).click()
    await expect(details.getByRole('button', { name: 'Tenant name', exact: true })).toBeDisabled()
    await details.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.getByText('20,000 / 20,000', { exact: true })).toBeVisible()
    await picture(page, info, 'agreement-limit')
    // A paste longer than the room left is cut to that room: the field holds the limit, not the paste refused.
    await editor.fill('x'.repeat(19_990))
    await editor.press('End')
    await editor.evaluate(node => {
      const data = new DataTransfer()
      data.setData('text/plain', 'y'.repeat(50))
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect(page.getByText('20,000 / 20,000', { exact: true })).toBeVisible()
    await expect(editor).toHaveText('x'.repeat(19_990) + 'y'.repeat(10))
  } finally {
    const restored = await page.request.put(template, { data: { text: original.text } })
    expect(restored.status(), await restored.text()).toBe(200)
    expect(await restored.json()).toEqual(original)
  }
}

test('the agreement opens with its held text and refreshes behind the editor', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-63']!
  const index = `/dashboard/${tenant.slug}/products/${home.id}/agreement`
  const leaf = `${index}/template`
  const document = resolveDashboardLevels(leaf).at(-1)!.documentPath
  const template = `/api/editor/organizations/${tenant.organizationId}/products/${home.id}/agreement-template`
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  try {
    const initial = await page.request.get(template)
    expect(initial.status()).toBe(200)
    const original = await initial.json() as { text: string | null }
    const pdf = await page.request.get(resolveDashboardLevels(`${index}/pdf`).at(-1)!.documentPath)
    expect(pdf.status()).toBe(200)
    const asset = (await pdf.json()).fields.find((field: { key: string }) => field.key === 'asset_id')?.value as string
    const write = async (text: string | null) => {
      const response = await page.request.put(template, { data: { text } })
      expect(response.status(), await response.text()).toBe(200)
    }
    const held = 'Held agreement wording.\n'.repeat(65)
    const refreshed = 'Updated on the server.\n'.repeat(65)
    const draft = `${held}A line written in the editor.`
    const matchDocument = (url: URL) => url.pathname + url.search === document
    const matchText = (url: URL) => url.pathname === template
    const isDocumentRead = (request: import('@playwright/test').Request) => request.method() === 'GET' && matchDocument(new URL(request.url()))
    const matchRead = (response: import('@playwright/test').Response) => isDocumentRead(response.request())
    // Each line of the agreement is one paragraph of the editor, so its lines are compared one by one.
    const editor = page.getByRole('textbox', { name: 'Write your template', exact: true })
    const openTemplate = () => visibleRow(page, 'template').click()
    const closeTemplate = () => page.getByRole('button', { name: 'Cancel', exact: true }).click()
    try {
      await write(held)
      const fulfillDocument = async (route: import('@playwright/test').Route, response: import('@playwright/test').APIResponse) => {
        const body = await response.json()
        await route.fulfill({ response, json: { ...body,
          floating_action: { id: 'agreement-index', label: 'Agreement overview', to: index },
          cards: [{ id: 'agreement-check', card_style: 'banner', label: 'Check template',
            action: { kind: 'request', label: 'Check template', requests: [{ path: template, method: 'PUT', body: { data: { text: held } } }] } }],
        } })
      }
      await page.route(matchDocument, async route => fulfillDocument(route, await route.fetch()))
      const heldDocument = page.waitForResponse(matchRead)
      let separateReads = 0
      page.on('request', request => {
        if (request.method() === 'GET' && matchText(new URL(request.url()))) separateReads++
      })
      await page.goto(index)
      const ahead = await heldDocument
      expect(ahead.status()).toBe(200)
      expect(await ahead.finished()).toBeNull()
      // Returning to the agreement index reads the updated template document ahead once.
      const readsAfterSave: import('@playwright/test').Request[] = []
      let countReadsAfterSave: ((request: import('@playwright/test').Request) => void) | undefined
      for (const keepDraft of [false, true]) {
        await write(keepDraft ? held : refreshed)
        const gate = Promise.withResolvers<undefined>()
        const requested = Promise.withResolvers<undefined>()
        let opening: import('@playwright/test').Request | undefined
        const wait = async (route: import('@playwright/test').Route) => {
          opening = route.request()
          const response = await route.fetch()
          requested.resolve(undefined)
          await gate.promise
          await fulfillDocument(route, response)
        }
        await page.route(matchDocument, wait, { times: 1 })
        try {
          await openTemplate()
          await requested.promise
          await expect(editor).toBeEditable()
          await expect(editor.locator('p')).toHaveText((keepDraft ? refreshed : held).split('\n'))
          if (keepDraft) await editor.fill(draft)
          else await editor.focus()
          // The editor shows the whole agreement, so the reader scrolls the sheet that holds it, not the field.
          await expect.poll(() => editor.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true)
          const before = await editor.evaluate(node => {
            let pane = node.parentElement
            while (pane && !(/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement
            if (!pane) throw new Error('The agreement sheet does not scroll')
            pane.scrollTop = pane.scrollHeight
            return pane.scrollTop
          })
          expect(before).toBeGreaterThan(0)
          if (keepDraft) {
            await picture(page, info, 'agreement-held-refresh')
            const writeSent = page.waitForResponse(response => response.request().method() === 'PUT' && matchText(new URL(response.url())))
            // Let the index hold the new template document before forcing an error on the next open.
            const refreshedAfterSave = page.waitForResponse(response => matchRead(response) && response.request() !== opening)
            countReadsAfterSave = request => {
              if (isDocumentRead(request) && request !== opening) readsAfterSave.push(request)
            }
            page.on('request', countReadsAfterSave)
            await page.getByRole('button', { name: 'Save', exact: true }).click()
            expect((await writeSent).status()).toBe(200)
            const stored = await page.request.get(template)
            expect(stored.status()).toBe(200)
            expect(await stored.json()).toEqual({ text: draft })
            gate.resolve(undefined)
            await expect(page).toHaveURL(index)
            const answer = await refreshedAfterSave
            expect(answer.status()).toBe(200)
            expect(await answer.finished()).toBeNull()
          } else {
            const finished = page.waitForResponse(matchRead)
            gate.resolve(undefined)
            expect((await finished).status()).toBe(200)
            await expect(editor.locator('p')).toHaveText(held.split('\n'))
            expect(await editor.evaluate(node => { let pane = node.parentElement; while (pane && !(/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement; if (!pane) throw new Error('The agreement sheet does not scroll'); return pane.scrollTop })).toBe(before)
            await editor.blur()
            await expect(editor.locator('p')).toHaveText(refreshed.split('\n'))
            await closeTemplate()
            await expect(page).toHaveURL(index)
          }
        } finally {
          gate.resolve(undefined)
          await page.unroute(matchDocument, wait)
        }
      }
      await expect(visibleRow(page, 'template')).toContainText('Your template')
      const saved = await page.request.get(template)
      expect(saved.status()).toBe(200)
      expect(await saved.json()).toEqual({ text: draft })
      // A refused write keeps the draft even when a navigation tap was queued during the request.
      const reject = Promise.withResolvers<undefined>()
      const writing = Promise.withResolvers<undefined>()
      const refusedSave = async (route: import('@playwright/test').Route) => {
        if (route.request().method() !== 'PUT') return route.fallback()
        writing.resolve(undefined)
        await reject.promise
        await route.fulfill({ status: 422, json: { message: 'The template could not be saved.' } })
      }
      const failedRead = async (route: import('@playwright/test').Route) => {
        await route.fulfill({ status: 500, json: {} })
      }
      if (countReadsAfterSave) page.off('request', countReadsAfterSave)
      expect(readsAfterSave).toHaveLength(1)
      await page.route(matchDocument, failedRead, { times: 1 })
      await page.route(matchText, refusedSave)
      try {
        const failed = page.waitForResponse(response => matchRead(response) && response.status() === 500)
        await openTemplate()
        await failed
        await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible()
        await expect(editor).toBeEditable()
        await expect(editor.locator('p')).toHaveText(draft.split('\n'))
        await editor.fill(refreshed)
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await writing.promise
        await expect(page.getByRole('button', { name: 'Check template', exact: true })).toBeDisabled()
        await page.getByRole('link', { name: 'Agreement overview', exact: true }).click()
        reject.resolve(undefined)
        await expect(page.getByRole('alert').filter({ hasText: 'The template could not be saved.' })).toBeVisible()
        await expect(page).toHaveURL(leaf)
        await expect(editor.locator('p')).toHaveText(refreshed.split('\n'))
      } finally {
        reject.resolve(undefined)
        await page.unroute(matchText, refusedSave)
        await page.unroute(matchDocument, failedRead)
      }
      const retryWrite = page.waitForResponse(response => response.request().method() === 'PUT' && matchText(new URL(response.url())))
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      expect((await retryWrite).status()).toBe(200)
      await expect(page).toHaveURL(index)
      const retried = await page.request.get(template)
      expect(retried.status()).toBe(200)
      expect(await retried.json()).toEqual({ text: refreshed })
      expect(separateReads).toBe(0)
      await page.context().setOffline(true)
      await expect(page.getByTestId('dashboard-offline-state').getByRole('heading')).toHaveText('No internet connection')
      await expect(page.getByText('Write your template', { exact: true })).toBeHidden()
    } finally {
      await page.context().setOffline(false)
      const restored = await page.request.put(template, { data: original.text === null ? { text: null, asset_id: asset || null } : { text: original.text } })
      expect(restored.status(), await restored.text()).toBe(200)
      const restoredText = await page.request.get(template)
      expect(restoredText.status()).toBe(200)
      expect(await restoredText.json()).toEqual(original)
      const restoredPdf = await page.request.get(resolveDashboardLevels(`${index}/pdf`).at(-1)!.documentPath)
      expect(restoredPdf.status()).toBe(200)
      expect((await restoredPdf.json()).fields.find((field: { key: string }) => field.key === 'asset_id').value).toBe(asset)
    }
    const other = seededTenant('legal')
    const menu = () => page.getByRole('link', { name: 'Menu', exact: true }).filter({ visible: true }).first()
    await menu().click()
    await expect(page.getByRole('heading', { name: 'Menu', exact: true }).filter({ visible: true })).toBeVisible()
    await picture(page, info, 'workspace-menu')
    await visibleRow(page, 'workspaces').click()
    await expect(page.getByRole('heading', { name: 'Organizations', exact: true }).filter({ visible: true })).toBeVisible()
    await picture(page, info, 'workspace-picker')
    await visibleRow(page, other.organizationId).click()
    await expect(page).toHaveURL(new RegExp(`/dashboard/${other.slug}(?:[/?]|$)`))
    await expect(editor).toBeHidden()
    await expect(page.getByText(draft, { exact: true })).toHaveCount(0)
    // In Personal, its row carries the check the open business gets, and opens nothing.
    expect((await page.request.post('/api/auth/organization/set-active', { headers: authRequestHeaders(baseURL!), data: { organizationId: null } })).status()).toBe(200)
    const picker = await page.request.get(`/api/account/screen?${new URLSearchParams({ path: ACCOUNT_WORKSPACE_PICKER.to })}`)
    expect(picker.status(), await picker.text()).toBe(200)
    const personal = (await picker.json() as { rows: Array<{ id: string; icon?: string; symbol?: string; to?: string; action?: unknown }> }).rows.find(row => row.id === 'personal')
    expect(personal).toMatchObject({ icon: 'i-lucide-check', symbol: 'checkmark' })
    expect(personal?.to).toBeUndefined()
    expect(personal?.action).toBeUndefined()
    await page.goto(ACCOUNT_WORKSPACE_PICKER.to)
    // The account screen behind the sheet has its own "personal" row (Personal information); the sheet's Personal is a disabled button.
    const personalRow = page.getByRole('button', { name: 'Personal', exact: true })
    await expect(personalRow).toBeDisabled()
    await personalRow.scrollIntoViewIfNeeded()
    await picture(page, info, 'workspace-picker-personal')
    expect((await page.request.post('/api/auth/organization/set-active', { headers: authRequestHeaders(baseURL!), data: { organizationId: other.organizationId } })).status()).toBe(200)
    await page.goto(`/dashboard/${other.slug}`)
    await menu().click()
    await visibleRow(page, 'log-out').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Log out', exact: true }).click()
    await expect(page).toHaveURL(/\/login(?:\?|$)/)
    expect((await page.request.get(document)).status()).toBe(401)
  } finally { await release() }
})

for (const status of [401, 403, 404]) {
  test(`a held agreement is replaced when its open pane is refused with ${status}`, async ({ page, baseURL }) => {
    const tenant = seededTenant('lodging')
    const home = tenant.products['cabin-63']!
    const index = `/dashboard/${tenant.slug}/products/${home.id}/agreement`
    const endpoint = resolveDashboardLevels(`${index}/template`).at(-1)!.documentPath
    const matches = (url: URL) => url.pathname + url.search === endpoint
    const editor = page.getByRole('textbox', { name: 'Write your template', exact: true })
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const ahead = page.waitForResponse(response => response.request().method() === 'GET' && matches(new URL(response.url())))
    await page.goto(index)
    const held = await ahead
    expect(held.status()).toBe(200)
    expect(await held.finished()).toBeNull()
    const asked = Promise.withResolvers<undefined>()
    const refuse = Promise.withResolvers<undefined>()
    const respond = async (route: import('@playwright/test').Route) => {
      asked.resolve(undefined)
      await refuse.promise
      await route.fulfill({ status, json: {} })
    }
    await page.route(matches, respond, { times: 1 })
    try {
      await visibleRow(page, 'template').click()
      await expect(editor).toBeEditable()
      await asked.promise
      refuse.resolve(undefined)
      if (status === 401) await expect(page).toHaveURL(/\/login\?/)
      else {
        // A refused page of the workspace says so in its own pane, under the member's own tabs, and the address stays.
        await expect(page.getByTestId('dashboard-not-found').getByRole('heading')).toHaveText('Page not found')
        await expect(page.getByTestId('dashboard-nav')).toBeVisible()
        await expect(page).toHaveURL(new URL(`${index}/template`, baseURL).href)
      }
      await expect(editor).toHaveCount(0)
    } finally {
      refuse.resolve(undefined)
      await page.unroute(matches, respond)
    }
  })
}

test('legal agreement shows a short retainer field label', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('legal')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.goto(`/dashboard/${tenant.slug}/products/${tenant.products['family-law']!.id}/agreement/template`)
  await page.getByRole('button', { name: 'Add details', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Add details', exact: true }).getByRole('button', { name: 'Retainer in trust', exact: true })).toBeEnabled()
  await picture(page, info, 'agreement-service')
})

test('Catalog searches beyond the first page and opens the matching listing', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const root = `/dashboard/${tenant.slug}/products`
  await page.goto(root)
  // The header's one Add offers a home beside every other offering, and Search opens the box.
  await expect(page.getByRole('heading', { name: 'Your listings', exact: true })).toBeVisible()
  await page.getByTestId('dashboard-action-add').filter({ visible: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Add home', exact: true })).toHaveAttribute('href', `${root}/new?kind=stay&setup=guided`)
  await expect(page.getByRole('menuitem', { name: 'Add offering', exact: true })).toHaveAttribute('href', `${root}/new`)
  await page.getByTestId('dashboard-action-add').filter({ visible: true }).click()
  await page.getByRole('link', { name: 'Search listings', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search listings', exact: true }).fill('Cabin 64')
  const result = page.getByTestId(`selector-item-${tenant.products['cabin-64']!.id}`).filter({ visible: true })
  await expect(result).toBeVisible()
  await expect(page.getByTestId(`selector-item-${tenant.products['cabin-01']!.id}`).filter({ visible: true })).toHaveCount(0)
  await captureWholePage(page, info.outputPath('menu-parity-catalog-stays-375.png'))
  // The search is still there on the way back from a result, by the header's Back and by the browser's, and under another filter, at both widths.
  for (const size of [{ width: 375, height: 844 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(size)
    for (const back of [() => page.getByTestId('dashboard-navbar-back').filter({ visible: true }).click(), () => page.goBack()]) {
      await result.click()
      await expect(page.getByRole('heading', { name: 'Listing editor', exact: true })).toBeVisible()
      await back()
      await expect(page.getByRole('searchbox', { name: 'Search listings', exact: true })).toHaveValue('Cabin 64')
      await expect(result).toBeVisible()
      await expect(page.getByTestId(`selector-item-${tenant.products['cabin-01']!.id}`).filter({ visible: true })).toHaveCount(0)
      for (const [filter, address] of [['Places to stay', `${root}?kind=stay`], ['All', root]] as const) {
        await page.getByRole('tab', { name: filter, exact: true }).filter({ visible: true }).click()
        await expect(page).toHaveURL(address)
        await expect(page.getByRole('searchbox', { name: 'Search listings', exact: true })).toHaveValue('Cabin 64')
        await expect(result).toBeVisible()
      }
    }
  }
  await page.getByRole('button', { name: 'Close search', exact: true }).click()
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await expect(page.getByTestId(`selector-item-${tenant.products['cabin-01']!.id}`).filter({ visible: true })).toBeVisible()
  // The browser's Back out of the search forgets what was typed: opened again, the box is empty over the full list.
  await page.getByRole('link', { name: 'Search listings', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search listings', exact: true }).fill('Cabin 64')
  await expect(page.getByTestId(`selector-item-${tenant.products['cabin-01']!.id}`).filter({ visible: true })).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(root)
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await page.getByRole('link', { name: 'Search listings', exact: true }).click()
  await expect(page.getByRole('searchbox', { name: 'Search listings', exact: true })).toHaveValue('')
  await expect(page.getByTestId(`selector-item-${tenant.products['cabin-01']!.id}`).filter({ visible: true })).toBeVisible()
})

test('the listing scroll clears View and other Catalog filters expose their tools', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const root = `/dashboard/${tenant.slug}/products`
  await page.goto(`${root}/${tenant.products['cabin-64']!.id}`)
  await expect(page.getByRole('heading', { name: 'Listing editor', exact: true })).toBeVisible()
  const view = visibleRow(page, 'view')
  const last = visibleRow(page, 'location')
  await expect(view).toBeInViewport()
  await picture(page, info, 'listing-editor')
  await last.scrollIntoViewIfNeeded()
  const card = await last.boundingBox()
  const action = await view.boundingBox()
  expect(card!.y + card!.height).toBeLessThanOrEqual(action!.y)

  for (const [kind, add, search] of [['experience', 'Add experience', 'Search experiences'], ['item', 'Add product', 'Search products']]) {
    await page.goto(`${root}?kind=${kind}`)
    // The header's Add, not the empty state's action that goes to the same place.
    const addLink = page.getByTestId('dashboard-action-add').filter({ visible: true })
    await expect(addLink).toHaveAccessibleName(add)
    await expect(addLink).toHaveAttribute('href', `${root}/new?kind=${kind}`)
    await page.getByRole('link', { name: search, exact: true }).click()
    await expect(page.getByRole('searchbox', { name: search, exact: true })).toBeVisible()
    await picture(page, info, `catalog-${kind}`)
  }
})

test('Transactions displays complete filter labels at phone width', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('restaurant')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.goto(`/dashboard/${tenant.slug}/earnings/transactions`)
  for (const label of ['Last 12 months', 'All locations', 'All earnings types']) {
    const chip = page.getByText(label, { exact: true }).filter({ visible: true })
    // The filters are one row that scrolls sideways.
    await chip.scrollIntoViewIfNeeded()
    await expect(chip).toBeInViewport()
    expect(await chip.evaluate(node => node.scrollWidth <= Math.ceil(node.getBoundingClientRect().width))).toBe(true)
  }
  await wholePicture(page, info, 'transactions')
})

test('new authoring screens show one destination label, and an article’s Publish and Author controls', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const website = `/dashboard/${tenant.slug}/website`
  await page.goto(`${website}/posts/new`)
  const targets = page.getByText('Publish to', { exact: true }).filter({ visible: true })
  await expect(targets).toHaveCount(1)
  await targets.scrollIntoViewIfNeeded()
  await picture(page, info, 'new-post')
  await page.goto(`${website}/blog/new`)
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Post title', exact: true })).toBeInViewport()
  await expect(page.getByRole('textbox', { name: 'Article body', exact: true })).toBeEditable()
  await picture(page, info, 'new-article')
  // The author is one of the article's settings, opened from its bar once the writing is saved.
  await page.getByRole('textbox', { name: 'Post title', exact: true }).fill(`Byline ${crypto.randomUUID()}`)
  await page.getByTestId('editor-settings').click()
  await expect(page).toHaveURL(new RegExp(`${website}/blog/[^/]+/settings$`))
  const id = new URL(page.url()).pathname.split('/').at(-2)!
  try {
    const row = page.getByTestId('catalog-setting-author')
    await expect(row).toContainText('No author')
    await row.click()
    const author = page.getByRole('combobox', { name: 'Author', exact: true })
    const name = `Byline author ${crypto.randomUUID()}`
    await page.getByRole('button', { name: 'Add author', exact: true }).click()
    await page.getByRole('textbox', { name: 'Author name', exact: true }).fill(name)
    await page.getByRole('button', { name: 'Add author', exact: true }).click()
    await expect(author).toContainText(name)
    // Choosing from the list: none, then the new author again.
    for (const choice of ['No author', name]) {
      await author.click()
      await page.getByRole('option', { name: choice, exact: true }).click()
      await expect(author).toContainText(choice)
    }
    await page.locator('#dashboard-panel-blog-article-author').getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page).toHaveURL(`${website}/blog/${id}/settings`)
    await page.goto(`${website}/blog/${id}/author`)
    await expect(author).toContainText(name)
  } finally {
    expect((await page.request.delete(`/api/editor/organizations/${tenant.organizationId}/blog/${id}`)).status()).toBe(200)
  }
})

test('card surcharge enables its action only in the operation’s accepted range', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  const fixture = 'menu-parity-connected'
  try {
    await localSql(baseURL!, `INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, country, livemode, status, card_payments_status)
      VALUES ('${fixture}', '${tenant.organizationId}', 'acct_menu_parity', 'US', 0, 'ready', 'active')`)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.goto(`/dashboard/${tenant.slug}/payments/surcharge`)
    const rate = page.getByRole('textbox', { name: 'Surcharge rate (%)' })
    const action = page.getByRole('button', { name: 'Turn on surcharge', exact: true })
    await expect(rate).toHaveValue('')
    await expect(action).toBeDisabled()
    await expect(page.getByText('Enter a rate from 0.01% to 100%.', { exact: true })).toBeVisible()
    await picture(page, info, 'card-surcharge')
    for (const value of ['0', '0.001', '100.01']) {
      await rate.fill(value)
      await expect(action).toBeDisabled()
    }
    for (const value of ['0.01', '100']) {
      await rate.fill(value)
      await expect(action).toBeEnabled()
    }
    const path = '/api/dashboard/connect/surcharge?' + new URLSearchParams({ org: tenant.slug })
    const refused = await page.request.post(path, { data: { basis_points: 0 }, headers: { origin: new URL(baseURL!).origin } })
    expect(refused.status()).toBe(400)
    await rate.fill('1.5')
    const saved = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/dashboard/connect/surcharge')
    await action.click()
    expect((await saved).status()).toBe(200)
    expect(await readSql(baseURL!, `SELECT surcharge_basis_points FROM stripe_connected_accounts WHERE id = '${fixture}'`)).toEqual([{ surcharge_basis_points: 150 }])
  } finally {
    try { await localSql(baseURL!, `DELETE FROM stripe_connected_accounts WHERE id = '${fixture}'`) } finally { await release() }
  }
})

test('Sent and upcoming reads the cancellation reason from the cancelled message', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  const fixture = 'menu-parity-automatic-message'
  try {
    await localSql(baseURL!, `INSERT INTO scheduled_guest_messages (id, organization_id, product_id, booking_id, template_title, template_version, body, due_at, timezone, status, created_at, updated_at)
      SELECT '${fixture}', organization_id, product_id, id, 'Arrival reminder', 1, 'Check your arrival information before leaving.', '2099-12-01T10:00:00.000Z',
        'Asia/Bangkok', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM bookings WHERE organization_id = '${tenant.organizationId}' AND product_id = '${tenant.products['cabin-64']!.id}' ORDER BY id LIMIT 1`)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const path = `/dashboard/${tenant.slug}/messages/scheduled`
    await page.goto(path)
    const row = page.getByRole('listitem').filter({ hasText: 'Arrival reminder' })
    const cancelled = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(`/${fixture}/cancel`))
    await row.getByRole('button', { name: 'Cancel scheduled message', exact: true }).click()
    expect((await cancelled).status()).toBe(200)
    await page.reload()
    await expect(row.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(row.getByText('Cancelled by a workspace manager.', { exact: true })).toBeVisible()
    await picture(page, info, 'sent-and-upcoming')
    expect(await readSql(baseURL!, `SELECT reason, error_code FROM scheduled_guest_messages WHERE id = '${fixture}'`)).toEqual([{ reason: null, error_code: 'cancelled_by_manager' }])
    await page.context().addCookies([{ name: 'blawby-language', value: 'th', url: baseURL! }])
    await page.reload()
    await expect(row.getByText('ผู้จัดการพื้นที่ทำงานยกเลิกแล้ว', { exact: true })).toBeVisible()
    await picture(page, info, 'sent-and-upcoming-th')
  } finally {
    try { await localSql(baseURL!, `DELETE FROM scheduled_guest_messages WHERE id = '${fixture}'`) } finally { await release() }
  }
})

test('Hostaway starts quietly and Back returns from a blocked review to the selected export', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  await page.goto(`/dashboard/${tenant.slug}/integrations/hostaway-migration`)
  await expect(page.getByRole('switch', { name: 'I’ve paused the affected Airbnb listings.' })).not.toBeChecked()
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
  await expect(page.getByText('This field is required', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Check the value in this field.', { exact: true })).toHaveCount(0)
  await captureWholePage(page, info.outputPath('menu-parity-hostaway-pristine-375.png'))
  const start = addLocalDays(tenant.seedDay, 180)
  const end = addLocalDays(start, 2)
  const csv = [
    'Reservation ID,Listing ID,Guest Name,Arrival Date,Departure Date,Channel,Status,Total Price,Currency,Adults',
    `1,101,Example Guest A,${start},${end},direct,new,600,${tenant.currency},1`,
    `2,101,Example Guest B,${start},${end},direct,new,600,${tenant.currency},1`,
  ].join('\n')
  const choose = async (contents: string) => {
    const choosing = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Choose a CSV file', exact: true }).click()
    await (await choosing).setFiles({ name: 'reservations.csv', mimeType: 'text/csv', buffer: Buffer.from(contents) })
  }
  await choose(csv)
  await page.getByRole('switch', { name: 'I’ve paused the affected Airbnb listings.' }).click()
  const next = page.getByRole('button', { name: 'Next', exact: true })
  await next.click()
  await expect(page.getByText('Step 2 of 6', { exact: true })).toBeVisible()
  await next.click()
  await expect(page.getByText('Step 3 of 6', { exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: 'Blawby home for 101', exact: true }).click()
  await page.getByRole('option', { name: 'Cabin 01', exact: true }).click()
  await page.getByRole('switch', { name: 'I’ve checked every affected calendar for manually blocked dates.' }).click()
  await next.click()
  await expect(page.getByText('Resolve the marked stays in Hostaway, then upload the corrected export.', { exact: true })).toBeVisible()
  await expect(page.getByText('Two exported reservations occupy the same home or unit on these nights', { exact: true })).toHaveCount(2)
  await expect(page.getByTestId('catalog-save')).toHaveCount(0)
  const back = page.getByTestId('catalog-back')
  await expect(back).toHaveText('Back')
  await expect(back).toBeInViewport()
  await picture(page, info, 'hostaway-review-back')
  for (const step of [3, 2, 1]) {
    await back.click()
    await expect(page.getByText(`Step ${step} of 6`, { exact: true })).toBeVisible()
  }
  await expect(page.getByText('reservations.csv', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose a CSV file', exact: true })).toBeEnabled()
  await choose(csv.split('\n').slice(0, 2).join('\n'))
  await next.click()
  await expect(page.getByText('Step 2 of 6', { exact: true })).toBeVisible()
  await next.click()
  await expect(page.getByText('Step 3 of 6', { exact: true })).toBeVisible()
  await next.click()
  await page.getByRole('button', { name: 'Import reviewed stays', exact: true }).click()
  await expect(page.getByText('Step 5 of 6', { exact: true })).toBeVisible()
  await expect(back).toHaveCount(0)
  // The seeded home has no live Airbnb connection. Use the server's step plan and simulate a successful calendar check.
  await page.route('**/api/dashboard/stays/migration/preview?**', async route => {
    expect(route.request().postDataJSON().step).toBe('verify')
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    const plan = await response.json()
    expect(plan.next).toBe('verify')
    await route.fulfill({ response, json: { ...plan, next: 'handover' } })
  }, { times: 1 })
  await page.getByRole('button', { name: 'Check Airbnb calendars', exact: true }).click()
  await expect(page.getByText('Step 6 of 6', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Complete the handover', exact: true })).toBeVisible()
  await expect(back).toHaveCount(0)
  await picture(page, info, 'hostaway-handover')
})

test('a workspace adds a reservation webhook, is told its signing secret once, and removes it', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const url = 'https://receiver.example/bookings'
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.goto(`/dashboard/${tenant.slug}/integrations`)
    await visibleRow(page, 'webhooks').click()
    await expect(page.getByText('No endpoints', { exact: true })).toBeVisible()
    const field = page.getByRole('textbox', { name: 'HTTPS endpoint URL' })
    const add = page.getByRole('button', { name: 'Add endpoint', exact: true })
    await field.fill('http://receiver.example/bookings')
    await expect(page.getByText('Enter a link starting with https://', { exact: true })).toBeVisible()
    await expect(add).toBeDisabled()
    await field.fill('https://receiver.example:8443/bookings')
    await add.click()
    await expect(page.getByText('Enter a public HTTPS URL.', { exact: true })).toBeVisible()
    await field.fill(url)
    await add.click()
    await expect(page.getByTestId('catalog-succeeded')).toHaveText(/^Save this signing secret now\. It is shown once: whsec_\S+$/)
    await expect(page.getByText(url, { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByText(url, { exact: true })).toBeVisible()
    await expect(page.getByText(/whsec_/)).toHaveCount(0)
    await picture(page, info, 'webhooks')
    const [address, remove] = [await page.getByText(url, { exact: true }).boundingBox(), await page.getByText('Remove', { exact: true }).boundingBox()]
    expect(address!.x + address!.width).toBeLessThanOrEqual(remove!.x)
    await page.getByRole('button', { name: 'Remove' }).click()
    await page.getByRole('button', { name: 'Remove endpoint', exact: true }).click()
    await expect(page.getByText('No endpoints', { exact: true })).toBeVisible()
    expect(await readSql(baseURL!, `SELECT id FROM webhook_endpoints WHERE organization_id = '${tenant.organizationId}'`)).toEqual([])
  } finally {
    await release()
  }
})

test('public profile edits all authored fields together and reloads the saved profile', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const profile = `/dashboard/account/profile/calendar/${tenant.organizationId}/profile`
  const biography = 'Welcome to our home by the coast. I enjoy helping guests settle in and discover the quieter corners of the area. Hosting has introduced me to people with wonderful stories, and I always appreciate hearing what brings them here. I am happy to share suggestions for a relaxed day, answer questions before arrival, and help guests feel comfortable throughout their visit.'
  await page.setViewportSize({ width: 375, height: 844 })
  await page.goto(profile)
  await page.getByRole('link', { name: 'Edit', exact: true }).click()
  await expect(page).toHaveURL(new RegExp('/profile/edit$'))
  const editor = page.getByRole('dialog')
  await editor.getByRole('textbox', { name: 'Name', exact: true }).fill('Demo host')
  await editor.getByRole('textbox', { name: 'About you', exact: true }).fill(biography)
  await expect.poll(() => editor.getByRole('textbox', { name: 'About you', exact: true }).evaluate(element => element.clientHeight >= element.scrollHeight)).toBe(true)
  await editor.getByRole('button', { name: 'Browse your media library', exact: true }).click()
  await page.getByRole('button', { name: 'Cabin interior', exact: true }).click()
  await page.screenshot({ path: info.outputPath('account-setup-profile-editor-375.png'), fullPage: true })
  const saved = page.waitForResponse(response => response.url().includes('/scheduling') && response.request().method() === 'PUT')
  await editor.getByTestId('catalog-save').click()
  expect((await saved).status()).toBe(200)
  await page.goto(profile)
  await page.reload()
  await expect(page.getByTestId('profile-stat-card')).toContainText('Demo host')
  await expect(page.getByTestId('catalog-biography')).toContainText(biography)
  await expect(page.locator(`img[src="${tenant.media['cabin-room']!.public_url}"]`).first()).toBeAttached()
  const sessionResponse = await page.request.get('/api/auth/get-session')
  expect(sessionResponse.status()).toBe(200)
  const session = await sessionResponse.json() as { user: { id: string; emailVerified: boolean } }
  await expect(page.getByText(`Email · ${session.user.emailVerified ? 'Verified' : 'Not verified'}`, { exact: true })).toBeVisible()
  await expect(page.getByTestId('profile-figure-0')).toHaveText('4Reviews')
  await expect(page.getByTestId('profile-figure-1')).toHaveText('4.75Rating')
  const more = page.getByTestId('catalog-biography').getByRole('button', { name: 'Read more', exact: true })
  await expect(more).toBeVisible()
  await page.screenshot({ path: info.outputPath('account-setup-public-profile-375.png'), fullPage: true })
  await more.click()
  await expect(more).toHaveCount(0)
  await page.goto(`${profile}/bio`)
  const introduction = page.getByRole('textbox', { name: 'About you', exact: true })
  await expect(introduction).toHaveValue(biography)
  await expect(introduction).toBeEditable()
  // The introduction is shown whole: the box grows with a long one, with nothing hidden behind an inner scroll, and returns to its height after.
  const savedHeight = await introduction.evaluate(element => element.clientHeight)
  await introduction.fill('An introduction long enough to need many more lines. '.repeat(40))
  await expect.poll(() => introduction.evaluate(element => element.clientHeight)).toBeGreaterThan(savedHeight)
  await expect.poll(() => introduction.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true)
  // Typing at the end of the long introduction, scrolled to the foot of what holds it, keeps the reader's place: the box is measured without the
  // scroll moving.
  const scrolled = () => introduction.evaluate(element => {
    let pane = element.parentElement
    while (pane && !(/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement
    return (pane ?? document.scrollingElement!).scrollTop
  })
  await introduction.press('End')
  await introduction.evaluate(element => {
    let pane = element.parentElement
    while (pane && !(/auto|scroll/.test(getComputedStyle(pane).overflowY) && pane.scrollHeight > pane.clientHeight)) pane = pane.parentElement
    const scroller = pane ?? document.scrollingElement!
    scroller.scrollTop = scroller.scrollHeight
  })
  const foot = await scrolled()
  expect(foot).toBeGreaterThan(0)
  await introduction.pressSequentially('more')
  expect(await scrolled()).toBeGreaterThanOrEqual(foot)
  await introduction.fill(biography)
  await expect.poll(() => introduction.evaluate(element => element.clientHeight)).toBe(savedHeight)
  await page.screenshot({ path: info.outputPath('account-setup-introduction-375.png'), fullPage: true })
})

test('earnings performance expands the selected month and preserves the future earnings choice', async ({ page, baseURL }, info) => {
  for (const vertical of ['lodging', 'restaurant', 'legal'] as const) {
    const tenant = seededTenant(vertical)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    const month = new Date().toISOString().slice(0, 7)
    await page.goto(`/dashboard/${tenant.slug}/menu`)
    await expect(page.getByTestId('dashboard-menu-earnings')).toBeVisible()
    await picture(page, info, `earnings-${vertical}-menu`)
    const path = `/dashboard/${tenant.slug}/earnings/performance?month=${month}`
    const response = await page.goto(path)
    expect(response?.status()).toBe(200)
    expect(response!.headers()['x-d1-batch-count']).toBe('1')
    const card = page.getByTestId('dashboard-menu-selected-month')
    // With future earnings off, nothing still to come is shown.
    for (const label of ['Paid', `Total (${tenant.currency})`]) await expect(card.getByText(label, { exact: true })).toBeVisible()
    await expect(card.getByText('Upcoming', { exact: true })).toHaveCount(0)
    const breakdown = card.getByRole('button', { name: 'Paid breakdown' })
    await expect(breakdown).toHaveAttribute('aria-expanded', 'false')
    await breakdown.click()
    await expect(breakdown).toHaveAttribute('aria-expanded', 'true')
    for (const label of ['Gross earnings', 'Adjustments', 'Service fee', 'Tax included in gross', 'Total paid']) await expect(card.getByText(label, { exact: true })).toBeVisible()
    await card.scrollIntoViewIfNeeded()
    await picture(page, info, `earnings-${vertical}-expanded`)
    await breakdown.click()
    await expect(card.getByText('Gross earnings', { exact: true })).toHaveCount(0)
    const future = page.getByRole('switch', { name: 'Display future earnings', exact: true })
    await future.click()
    await expect(page).toHaveURL(/future=true/)
    await expect(future).toBeChecked()
    await expect(card.getByText('Upcoming', { exact: true })).toBeVisible()
    await page.reload()
    await expect(future).toBeChecked()
    await expect(card.getByText('Upcoming', { exact: true })).toBeVisible()
    await wholePicture(page, info, `earnings-${vertical}-comparison`)
    await page.goto(`/dashboard/${tenant.slug}/earnings/transactions`)
    await expect(page.getByText('Last 12 months', { exact: true }).filter({ visible: true })).toBeVisible()
    await wholePicture(page, info, `transactions-${vertical}`)
    // contract/1.9.6-74: MenuInsights.swift uses this exact performance query.
    const native = await page.request.get(`/api/dashboard/payments?org=${tenant.slug}&view=performance&year=${month.slice(0, 4)}&month=${month}&comparison=previous_year`)
    expect(native.status()).toBe(200)
    const report = await native.json() as { months: Array<{ month: string; total: number; paid: number; refunded: number; channels: number }>; comparison: { year: number } }
    expect(report.comparison.year).toBe(Number(month.slice(0, 4)) - 1)
    for (const entry of report.months) expect(entry.total).toBe(entry.paid - entry.refunded + entry.channels)
  }
})


// The drawn text's fractional width, not the whole-pixel scroll and client widths, which can be equal while the text is cut.
const figureIsWhole = (element: Element) => {
  const range = document.createRange()
  range.selectNodeContents(element)
  return range.getBoundingClientRect().width <= element.getBoundingClientRect().width
}

test('the Menu\'s Earnings figure shows an ordinary and a seven-figure month whole on one line at 375 px', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  const fixture = 'menu-parity-long-figure'
  const now = new Date().toISOString()
  const figure = page.getByTestId('dashboard-menu-earnings-figure')
  try {
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.setViewportSize({ width: 375, height: 812 })
    // The fixture's own month: an ordinary two-decimal amount is whole too.
    await page.goto(`/dashboard/${tenant.slug}/menu`)
    await expect(figure).toContainText(/\d\.\d\d/)
    await page.evaluate(() => document.fonts.ready)
    expect(await figure.evaluate(figureIsWhole)).toBe(true)
    const earned = Number((await figure.textContent())!.replace(/[^\d.]/g, ''))
    await localSql(baseURL!, `INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at)
      VALUES ('${fixture}', '${tenant.organizationId}', 'acct_menu_parity', 0, 'booking', '${tenant.currency}', 123456789, '{"title":"Stay"}', 123456789, 0, '${now}', '${now}')`)
    await page.goto(`/dashboard/${tenant.slug}/menu`)
    await expect(figure).toBeVisible()
    // The amount is the whole of it, on one line, with nothing cut off: the type is smaller, not the number.
    await expect(figure).toContainText((earned + 1_234_567.89).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
    await expect(figure).not.toContainText('…')
    await page.evaluate(() => document.fonts.ready)
    expect(await figure.evaluate(figureIsWhole)).toBe(true)
    expect(await figure.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeLessThan(32)
    await picture(page, info, 'menu-earnings-long-figure-375')
  } finally {
    try { await localSql(baseURL!, `DELETE FROM payments WHERE id = '${fixture}'`) } finally { await release() }
  }
})

test('a month\'s Transactions link lists a payment made just after midnight on its first day in the business\'s clock, and no checkout abandoned before it became a booking', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  const fixture = 'menu-parity-local-day-payment'
  // Two months ago, at 00:30 on its first day in the business's own clock.
  const now = new Date()
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 7)
  const wall = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 1, 0, 30)
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tenant.timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(new Date(wall)).map(part => [part.type, Number(part.value)]))
  const paidAt = new Date(wall - (Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!) - wall)).toISOString()
  try {
    await localSql(baseURL!, `INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, currency, amount, price_snapshot_json, captured_amount, refunded_amount, created_at, updated_at)
      VALUES ('${fixture}', '${tenant.organizationId}', 'acct_menu_parity', 0, 'booking', '${tenant.currency}', 123400, '{"title":"Stay"}', 123400, 0, '${paidAt}', '${paidAt}'),
        ('${fixture}-abandoned', '${tenant.organizationId}', 'acct_menu_parity', 0, 'booking', '${tenant.currency}', 123400, '{"title":"Stay"}', 0, 0, '${paidAt}', '${paidAt}')`)
    // A card payment for a seeded stay, holding the nights its checkout priced and what Stripe took for it, so its payment and refund form name the guest, the home, the days and the money.
    await localSql(baseURL!, `INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, price_snapshot_json, capture_balance_json, captured_amount, refunded_amount, created_at, updated_at)
      SELECT '${fixture}-stay', organization_id, 'acct_menu_parity', 0, 'booking', id, currency, total_minor,
        json_object('title', 'Cove Cabin 64', 'stay', json_object('nightly', (SELECT json_group_array(json_object('date', n.date, 'price_minor', b.total_minor / (SELECT COUNT(*) FROM stay_nights c WHERE c.booking_id = b.id))) FROM stay_nights n WHERE n.booking_id = b.id))),
        json_object('currency', currency, 'amount', total_minor, 'deducted_fee_amount', total_minor / 25, 'net', total_minor - total_minor / 25), total_minor, 0, '${paidAt}', '${paidAt}'
        FROM bookings b WHERE organization_id = '${tenant.organizationId}' AND product_id = '${tenant.products['cabin-64']!.id}' ORDER BY id LIMIT 1`)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.goto(`/dashboard/${tenant.slug}/earnings/performance?month=${month}`)
    await page.getByRole('button', { name: 'Paid breakdown' }).click()
    await page.getByRole('link', { name: 'View transactions' }).click()
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10)
    await expect(page).toHaveURL(new RegExp(`/earnings/transactions\\?from=${month}-01&through=${last}$`))
    const day = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', ...(month.startsWith(new Intl.DateTimeFormat('en', { timeZone: tenant.timezone, year: 'numeric' }).format(now)) ? {} : { year: 'numeric' }), timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`))
    // The payment has no buyer, so its state stands alone.
    for (const line of [day, 'Paid']) await expect(visibleRow(page, fixture).getByText(line, { exact: true })).toBeVisible()
    // A checkout that charged nothing and never became a booking (no subject) is not a transaction.
    await expect(page.getByTestId(`catalog-${fixture}-abandoned`)).toHaveCount(0)
    await picture(page, info, 'row-07-transactions-local-day')
    // The search finds a payment by its reservation's confirmation code, and closing it lists the month again.
    const [{ subject_id: booking }] = await readSql(baseURL!, `SELECT subject_id FROM payments WHERE id = '${fixture}-stay'`) as [{ subject_id: string }]
    const [{ guest_name: guest }] = await readSql(baseURL!, `SELECT json_extract(payload_json, '$.guest.name') AS guest_name FROM conversations
      WHERE organization_id = '${tenant.organizationId}' AND booking_id = '${booking}' AND kind = 'booking'`) as [{ guest_name: string }]
    expect(guest).toBeTruthy()
    const search = page.getByRole('searchbox', { name: 'Search by guest or confirmation code', exact: true })
    await page.getByRole('button', { name: 'Search by guest or confirmation code', exact: true }).click()
    await search.fill(booking.slice(0, 8).toUpperCase())
    await search.press('Enter')
    await expect(visibleRow(page, fixture)).toHaveCount(0)
    await expect(visibleRow(page, `${fixture}-stay`)).toBeVisible()
    await wholePicture(page, info, 'transactions-search')
    await page.getByRole('button', { name: 'Close', exact: true }).filter({ visible: true }).click()
    await expect(visibleRow(page, fixture)).toBeVisible()
    await page.goto(`/dashboard/${tenant.slug}/bookings/${booking}`)
    await page.getByText(guest, { exact: true }).filter({ visible: true }).first().waitFor({ state: 'visible' })
    await wholePicture(page, info, 'reservation-payment')
    await page.goto(`/dashboard/${tenant.slug}/bookings/payment/${fixture}-stay`)
    const refund = visibleRow(page, `${fixture}-stay-refund`)
    await expect(refund).toBeVisible()
    await expect(page.getByText(/^\d+ nights x /)).toBeVisible()
    await expect(page.getByText('Service fee', { exact: true })).toBeVisible()
    await wholePicture(page, info, 'payment')
    await refund.click()
    await expect(page.getByText('Send to', { exact: true })).toBeVisible()
    await expect(visibleRow(page, 'guest')).toContainText(guest.trim().split(/\s+/)[0]!)
    await wholePicture(page, info, 'refund-form')
    // One refund sent, one on its way and one Stripe refused: each is a line of its own. Somebody other than the guest paid, so the page names them too.
    const payer = findE2eAuthFixture('user-e2e-lodging-invitee')
    await localSql(baseURL!, `UPDATE payments SET refunded_amount = 50000, buyer_user_id = '${payer.id}', stripe_payment_intent_id = 'pi_menu_parity' WHERE id = '${fixture}-stay'`)
    await localSql(baseURL!, `INSERT INTO payment_refunds (id, payment_id, idempotency_key, amount, reason, status, created_at, updated_at) VALUES
      ('${fixture}-sent', '${fixture}-stay', '${fixture}-sent', 50000, 'business', 'succeeded', '${paidAt}', '${paidAt}'), ('${fixture}-pending', '${fixture}-stay', '${fixture}-pending', 30000, 'business', 'pending', '${paidAt}', '${paidAt}'), ('${fixture}-refused', '${fixture}-stay', '${fixture}-refused', 20000, 'business', 'failed', '${paidAt}', '${paidAt}')`)
    await page.goto(`/dashboard/${tenant.slug}/bookings/payment/${fixture}-stay`)
    for (const label of ['Refund sent', 'Refund on its way', 'Refund failed', `Paid by ${payer.name}`]) await expect(page.getByText(label, { exact: true })).toBeVisible()
    await expect(page.getByText('Details', { exact: true }).filter({ visible: true })).toHaveCount(1)
    await wholePicture(page, info, 'payment-refunded')
    await refund.click()
    const firstName = guest.trim().split(/\s+/)[0]!
    await expect(visibleRow(page, 'guest')).toContainText(firstName)
    await expect(page.getByRole('textbox', { name: `Note to ${firstName}`, exact: true })).toBeEditable()
    await wholePicture(page, info, 'refund-form')
    await page.getByRole('textbox', { name: /^Amount/ }).fill('1')
    await page.getByRole('textbox', { name: `Note to ${firstName}`, exact: true }).fill('Partial refund for the stay')
    const preparing = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/dashboard/payments/refund')
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    const prepared = await preparing
    expect(prepared.status()).toBe(200)
    await expect(page.getByRole('button', { name: 'Approve and send money', exact: true })).toBeVisible()
    await expect(page.getByText('Send THB 1.00?', { exact: true })).toBeVisible()
    await expect(visibleRow(page, 'note')).toHaveText('“Partial refund for the stay”')
    await expect(visibleRow(page, 'recipient')).toContainText(payer.name)
    await expect(visibleRow(page, 'guest')).toContainText(guest)
    await wholePicture(page, info, 'refund-approval')
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.goto(`/dashboard/${tenant.slug}/bookings/payment/${fixture}-stay`)
    // Only the refund Stripe confirmed is taken away: the one on its way and the one it refused read as their amounts alone.
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(page.getByText('Refund failed', { exact: true }).filter({ visible: true })).toBeVisible()
    await captureWholePage(page, info.outputPath('menu-parity-payment-refunded-1280.png'))
    await page.goto(`/dashboard/${tenant.slug}/earnings/refunds`)
    await expect(visibleRow(page, `${fixture}-sent`)).toContainText(/-\D{0,5}500/)
    for (const [id, amount] of [['pending', '300'], ['refused', '200']] as const) {
      await expect(visibleRow(page, `${fixture}-${id}`)).toContainText(amount)
      await expect(visibleRow(page, `${fixture}-${id}`)).not.toContainText(new RegExp(`-\\D{0,5}${amount}`))
    }
    await captureWholePage(page, info.outputPath('menu-parity-refunds-1280.png'))
    await page.setViewportSize({ width: 375, height: 900 })
    await expect(visibleRow(page, `${fixture}-refused`)).toBeVisible()
    await wholePicture(page, info, 'refunds')
  } finally {
    try {
      await localSql(baseURL!, `DELETE FROM payment_authorizations WHERE payment_id = '${fixture}-stay'`)
      await localSql(baseURL!, `DELETE FROM payment_refunds WHERE payment_id = '${fixture}-stay'`)
      await localSql(baseURL!, `DELETE FROM payments WHERE id IN ('${fixture}', '${fixture}-abandoned', '${fixture}-stay')`)
    } finally { await release() }
  }
})

test('released iPhone account, team and invitation requests decode', async ({ page, baseURL }) => {
  const tenant = seededTenant('lodging')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const string = (value: unknown) => expect(typeof value).toBe('string')
  const optionalString = (value: unknown) => expect(value === undefined || value === null || typeof value === 'string').toBe(true)
  // contract/1.9.6-74 AccountSettings.swift: AccountScreen { title, rows [{ id, label, summary?, native?, query? [String: String] }] } from accountScreen("account").
  const account = await page.request.get('/api/account/screen?view=account')
  expect(account.status()).toBe(200)
  const accountScreen = await account.json() as { title: unknown; rows: Array<{ id: unknown; label: unknown; summary?: unknown; native?: unknown; query?: Record<string, unknown> | null }> }
  string(accountScreen.title)
  expect(accountScreen.rows.length).toBeGreaterThan(0)
  for (const row of accountScreen.rows) {
    string(row.id); string(row.label); optionalString(row.summary); optionalString(row.native)
    if (row.query !== undefined && row.query !== null) for (const value of Object.values(row.query)) string(value)
  }
  // contract/1.9.6-74 TeamModels.swift: OrganizationTeam from GET /api/dashboard/members, which TeamManagementView.swift loads.
  const members = await page.request.get(`/api/dashboard/members?org=${tenant.slug}`)
  expect(members.status()).toBe(200)
  const team = await members.json() as { members: Array<Record<string, unknown> & { user: Record<string, unknown>; roleChoices: Array<Record<string, unknown>> }>
    invitations: Array<Record<string, unknown> & { delivery: Record<string, unknown> }>; inviteRoles: Array<Record<string, unknown>>; canViewInvitations: unknown }
  expect(typeof team.canViewInvitations).toBe('boolean')
  expect(team.members.length).toBeGreaterThan(0)
  for (const member of team.members) {
    string(member.id); string(member.role); string(member.roleLabel); expect(typeof member.isCurrentUser).toBe('boolean'); expect(typeof member.canRemove).toBe('boolean')
    string(member.user.name); string(member.user.email); optionalString(member.user.image)
    for (const choice of member.roleChoices) { string(choice.value); string(choice.label) }
  }
  expect(team.members.filter(member => member.isCurrentUser)).toHaveLength(1)
  for (const role of team.inviteRoles) { string(role.value); string(role.label) }
  for (const invitation of team.invitations) {
    for (const key of ['id', 'email', 'role', 'roleLabel', 'expiresAt', 'statusLabel']) string(invitation[key])
    for (const key of ['canResend', 'canCancel']) expect(typeof invitation[key]).toBe('boolean')
    expect(typeof invitation.delivery.sent).toBe('boolean'); expect(typeof invitation.delivery.failed).toBe('boolean'); string(invitation.delivery.message)
  }
  // contract/1.9.6-74 TeamManagementView.swift: GET /api/dashboard/members with view=invite, decoded as StaffInviteScreen.
  const invite = await page.request.get(`/api/dashboard/members?org=${tenant.slug}&view=invite`)
  expect(invite.status()).toBe(200)
  const invitation = await invite.json() as Record<string, unknown> & { roles: Array<{ value: string; label: string; description: string; access: Array<{ value: string; label: string }> }>; listings: Array<{ listing_id: string; label: string }> }
  expect(Object.keys(invitation).sort()).toEqual(['email_label', 'listing_label', 'listings', 'no_access_label', 'organization_id', 'resend_label', 'role_label', 'roles', 'save_label', 'title'])
  expect(invitation.organization_id).toBe(tenant.organizationId)
  for (const key of ['title', 'email_label', 'role_label', 'listing_label', 'no_access_label', 'save_label', 'resend_label']) expect(typeof invitation[key]).toBe('string')
  expect(invitation.roles.length).toBeGreaterThan(0)
  for (const role of invitation.roles) {
    for (const key of ['value', 'label', 'description'] as const) expect(typeof role[key]).toBe('string')
    for (const access of role.access) { expect(typeof access.value).toBe('string'); expect(typeof access.label).toBe('string') }
  }
  expect(invitation.listings.length).toBeGreaterThan(0)
  for (const listing of invitation.listings) { expect(typeof listing.listing_id).toBe('string'); expect(typeof listing.label).toBe('string') }
})

test('a dish with allergens becomes a physical item, told before Save which of its details go', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('restaurant')
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const api = `/api/editor/organizations/${tenant.organizationId}/products`
  const created = await page.request.post(api, { data: { kind: 'dish', name: `Kind change ${crypto.randomUUID()}`,
    details: { allergens: ['Gluten', 'Dairy'], ingredients: ['Mushroom'], tagline: 'Wood-fired' }, variants: [{ name: 'Standard', prices: [{ unit_amount: 20000, currency: 'THB' }] }] } })
  expect(created.status(), await created.text()).toBe(201)
  const { product: { id } } = await created.json() as { product: { id: string } }
  try {
    await page.goto(`/dashboard/${tenant.slug}/products/${id}/kind`)
    const item = page.getByRole('radio', { name: 'Physical item', exact: true })
    await expect(item).toBeVisible()
    // A restaurant offers what its vertical sells, never a law firm's practice areas.
    const offered = ['Food or drink', 'Table reservation', 'Experience or class', 'Physical item']
    for (const name of offered) await expect(page.getByRole('radio', { name, exact: true })).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(offered.length)
    // The server refuses the kind the screen leaves out, from the dashboard's own write and from MCP alike.
    const refused = await page.request.patch(`${api}/${id}`, { data: { kind: 'service' } })
    expect(refused.status()).toBe(400)
    expect(await refused.json()).toMatchObject({ data: { code: 'PRODUCT_KIND_OUTSIDE_VERTICAL', field: 'kind', kinds: ['dish', 'table', 'experience', 'item'] } })
    const viaMcp = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'create_product', args: { organization_id: tenant.organizationId, kind: 'service', name: 'Family law consultation', active: false, idempotency_key: `kind-outside-${id}` } })
    expect(viaMcp.status()).toBe(200)
    const { result } = await viaMcp.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({ status: 400, code: 'PRODUCT_KIND_OUTSIDE_VERTICAL' })
    // Every other type has neither field, so each says so; the item is the one chosen here.
    await expect(item.getByText("Removes Allergens and Ingredients, which this type doesn't have.", { exact: true })).toBeVisible()
    await item.click()
    await wholePicture(page, info, 'offering-kind-change')
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === `${api}/${id}`)
    await page.getByRole('button', { name: 'Save', exact: true }).filter({ visible: true }).click()
    expect((await saved).status()).toBe(200)
    // Read back through the product read: the new kind, with only its own details.
    const read = await page.request.get(`${api}/${id}`)
    expect(read.status()).toBe(200)
    const { product } = await read.json() as { product: { kind: string; details: Record<string, unknown> } }
    expect(product.kind).toBe('item')
    expect(product.details).toEqual({ featured: false, tagline: 'Wood-fired' })
  } finally {
    expect((await page.request.delete(`${api}/${id}`)).status()).toBe(200)
  }
})

test('every workspace adds and retypes only the kinds its vertical sells, and an agency adds none', async ({ page, baseURL }, info) => {
  const labels = { dish: 'Food or drink', table: 'Table reservation', experience: 'Experience or class', item: 'Physical item', service: 'Practice area or consultation', stay: 'Place to stay' } as const
  type Kind = keyof typeof labels
  const kinds = Object.keys(labels) as Kind[]
  const offers = async (sold: readonly Kind[]) => {
    for (const kind of kinds) await expect(page.getByTestId(`catalog-${kind}`)).toHaveCount(sold.includes(kind) ? 1 : 0)
  }
  const retypes = async (sold: readonly Kind[]) => {
    for (const kind of sold) await expect(page.getByRole('radio', { name: labels[kind], exact: true })).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(sold.length)
  }
  // Add offers the vertical's kinds. Legal vouchers and places to stay are created through their own choices.
  const workspaces = [
    { key: 'lodging', sold: ['stay', 'experience', 'item'], retyped: 'item', typeOffers: ['experience', 'item'] },
    { key: 'experience', sold: ['experience', 'item'], retyped: 'experience', typeOffers: ['experience', 'item'] },
    { key: 'legal', sold: ['service', 'item'], retyped: 'service', typeOffers: ['service'] },
  ] as const
  for (const { key, sold, retyped, typeOffers } of workspaces) {
    const tenant = seededTenant(key)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    await page.goto(`/dashboard/${tenant.slug}/products/new`)
    await expect(page.getByTestId(`catalog-${sold[0]}`)).toBeVisible()
    await offers(sold)
    if (key === 'legal') await expect(page.getByTestId('catalog-item')).toContainText('Gift voucher')
    await wholePicture(page, info, `offering-add-${key}`)
    // The lodging fixture holds only homes, so its other kind is added here and removed after.
    const api = `/api/editor/organizations/${tenant.organizationId}/products`
    let added: string | null = null
    const seeded = Object.values(tenant.products).find(product => product.kind === retyped)
    if (!seeded) {
      const created = await page.request.post(api, { data: { kind: retyped, name: `Type offers ${crypto.randomUUID()}`, variants: [{ name: 'Standard', prices: [{ unit_amount: 2000 }] }] } })
      expect(created.status(), await created.text()).toBe(201)
      added = (await created.json() as { product: { id: string } }).product.id
    }
    try {
      await page.goto(`/dashboard/${tenant.slug}/products/${seeded?.id ?? added}/kind`)
      await expect(page.getByRole('radio', { name: labels[retyped], exact: true })).toBeVisible()
      await retypes(typeOffers)
      await wholePicture(page, info, `offering-kind-${key}`)
    } finally {
      if (added) {
        expect((await page.request.delete(`${api}/${added}`)).status()).toBe(200)
        // Read back through the workspace's catalog: the product added for this check is gone.
        const listed = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'list_products', args: { organization_id: tenant.organizationId, kind: retyped } })
        expect(listed.status()).toBe(200)
        expect(JSON.stringify(await listed.json())).not.toContain(added)
      }
    }
  }

  // An agency sells nothing: Add says so, and MCP refuses any product.
  const agency = seededTenant('agency')
  await loginAs(page.request, baseURL!, undefined, agency.organizationId)
  await page.goto(`/dashboard/${agency.slug}/products/new`)
  await expect(page.getByText('No offerings', { exact: true })).toBeVisible()
  await offers([])
  await wholePicture(page, info, 'offering-add-agency')
  const refused = await mcpRequest(page.request, baseURL!, { method: 'tools/call', toolName: 'create_product', args: { organization_id: agency.organizationId, kind: 'item', name: 'Studio print', active: false, idempotency_key: `agency-item-${crypto.randomUUID()}` } })
  expect(refused.status()).toBe(200)
  const { result } = await refused.json() as { result: { isError?: boolean; content: Array<{ text: string }> } }
  expect(result.isError).toBe(true)
  expect(JSON.parse(result.content[0]!.text)).toMatchObject({ status: 400, code: 'PRODUCT_KIND_OUTSIDE_VERTICAL' })

  for (const [key, changes, orders, repairs] of [['legal', true, false, false], ['restaurant', true, true, true], ['agency', false, false, false]] as const) {
    const tenant = seededTenant(key)
    await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
    expect((await page.goto(`/dashboard/${tenant.slug}/tasks`))?.status()).toBe(200)
    await expect(page.getByTestId('task-kind-all')).toBeVisible()
    await expect(page.getByTestId('task-kind-turnover')).toHaveCount(0)
    await expect(page.getByTestId('task-kind-maintenance')).toHaveCount(repairs ? 1 : 0)
    await expect(page.getByTestId('task-kind-booking_change')).toHaveCount(changes ? 1 : 0)
    await expect(page.getByTestId('task-kind-order_fulfillment')).toHaveCount(orders ? 1 : 0)
    await page.screenshot({ path: info.outputPath(`legal-walk-tasks-${key}.png`) })
  }
})

test('a room accessibility feature opens the room photo picker from its photos', async ({ page, baseURL }, info) => {
  const tenant = seededTenant('lodging')
  const home = tenant.products['cabin-64']!
  const rooms = `/api/dashboard/stay-homes/${home.id}/rooms`
  await loginAs(page.request, baseURL!, undefined, tenant.organizationId)
  const release = await acquireTenantMutationLock(info, tenant.organizationId)
  let roomId: string | undefined
  try {
    const created = await page.request.post(`${rooms}?org=${tenant.slug}`, { data: { type: 'bedroom' } })
    expect(created.status(), await created.text()).toBe(201)
    roomId = (await created.json() as { room: { id: string } }).room.id
    const room = `/dashboard/${tenant.slug}/products/${home.id}/photo/rooms/${roomId}`
    await page.goto(`${room}/accessibility/step_free_access`)
    await page.getByRole('radio', { name: 'Yes', exact: true }).click()
    await expect(page.getByText(/^Photos\s*\*$/u).filter({ visible: true })).toBeVisible()
    const add = page.getByRole('link', { name: 'Add photos', exact: true }).filter({ visible: true })
    await expect(add).toBeVisible()
    await wholePicture(page, info, 'room-accessibility-photos')
    await add.click()
    await expect(page).toHaveURL(`${room}/add`)
  } finally {
    if (roomId) expect((await page.request.delete(`${rooms}/${roomId}?org=${tenant.slug}`)).status()).toBe(200)
    await release()
  }
})
