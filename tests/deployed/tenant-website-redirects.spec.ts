import { expect, test } from '@playwright/test'
import { loginAs } from '../e2e/helpers/auth'

test('a host can open Redirects on the deployed Website dashboard', async ({ page, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await loginAs(page.request, baseURL!)
  const response = await page.goto('/dashboard/saltleaf-stays-demo/website/preferences/redirects')
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'Redirects', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'From', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'To', exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Type', exact: true })).toHaveText('301 Permanent')
  await expect(page.getByRole('button', { name: 'Add redirect', exact: true })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('website-redirects-deployed-375.png') })
})
