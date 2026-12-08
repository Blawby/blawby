import { expect, test } from '@playwright/test'
import { openTenantPage } from './helpers'
import { seededSiteHeaders, seededSiteURL, testBaseUrl } from './test-env'
import { loginAs } from './helpers/auth'
import { seededTenant } from './seed/manifest'
import type { ConversationPage } from '../../shared/messages-contract'
import { CAREER_JOB_SLUG_MAX_LENGTH } from '../../shared/career-jobs'

test('the Careers editor preserves draft edits and publishes the saved listing', async ({ page, browser }) => {
  const tenant = seededTenant('legal')
  const baseURL = testBaseUrl()
  const slug = `careers-${Date.now()}`
  const title = 'E2E Staff Attorney'
  const updatedDescription = 'Represent clients and work with the legal team. Support the practice as it grows.'
  const owner = await browser.newContext()
  try {
    await loginAs(owner.request, baseURL, 'user-e2e-ncls-owner')
    const dashboard = await owner.newPage()
    await dashboard.goto(`${baseURL}/dashboard/${encodeURIComponent(tenant.slug)}/website/careers`)
    await dashboard.getByLabel('Add a job').click()
    await dashboard.getByLabel('Job title').fill(title)
    await dashboard.getByLabel('URL slug').fill(slug)
    await dashboard.getByLabel('Summary').fill('Join the legal team.')
    await dashboard.getByLabel('Location').fill('Raleigh, NC')
    await dashboard.getByLabel('Job description').fill('Represent clients and work with the legal team.')
    let releaseCreateRequest: () => void = () => undefined
    let signalCreateRequestStarted: () => void = () => undefined
    const createRequestStarted = new Promise<void>((resolve) => {
      signalCreateRequestStarted = resolve
    })
    const createRequestGate = new Promise<void>((resolve) => {
      releaseCreateRequest = resolve
    })
    await dashboard.route('**/api/dashboard/career-jobs**', async route => {
      if (route.request().method() === 'POST') {
        signalCreateRequestStarted()
        await createRequestGate
      }
      await route.continue()
    })
    // The job is read back from the list once its create has answered; leaving earlier would cancel the request.
    const createResponsePromise = dashboard.waitForResponse(response =>
      response.url().includes('/api/dashboard/career-jobs') && response.request().method() === 'POST')
    try {
      await dashboard.getByRole('button', { name: 'Save draft', exact: true }).click()
      await createRequestStarted
      await expect(dashboard.getByLabel('Job title')).toHaveAttribute('readonly', '')
      await expect(dashboard.getByLabel('Job description')).toHaveAttribute('readonly', '')
    } finally {
      releaseCreateRequest()
    }
    await dashboard.unroute('**/api/dashboard/career-jobs**', { behavior: 'wait' })
    const createResponse = await createResponsePromise
    expect(createResponse.status(), await createResponse.text()).toBe(201)
    const openJob = async () => {
      await dashboard.goto(`${baseURL}/dashboard/${encodeURIComponent(tenant.slug)}/website/careers`)
      await dashboard.getByRole('link', { name: new RegExp(title) }).click()
    }
    await openJob()
    await expect(dashboard.getByRole('button', { name: 'Save changes', exact: true })).toBeVisible()
    await expect(dashboard.getByLabel('Job description')).toHaveValue('Represent clients and work with the legal team.')
    await dashboard.getByLabel('Job description').fill(updatedDescription)
    const saveResponsePromise = dashboard.waitForResponse(response =>
      response.request().method() === 'PATCH'
      && /^\/api\/dashboard\/career-jobs\/[a-f0-9-]{36}$/.test(new URL(response.url()).pathname))
    await dashboard.getByRole('button', { name: 'Save changes', exact: true }).click()
    const saveResponse = await saveResponsePromise
    expect(saveResponse.status(), await saveResponse.text()).toBe(200)
    await openJob()
    await expect(dashboard.getByLabel('Job description')).toHaveValue(updatedDescription)
    await dashboard.getByRole('button', { name: 'Publish listing', exact: true }).click()
    await openJob()
    await expect(dashboard.getByRole('button', { name: 'Close listing', exact: true })).toBeVisible()

    await openTenantPage(page, `${seededSiteURL('legal')}/careers/${slug}`, seededSiteHeaders('legal'))
    await expect(page).toHaveTitle(`${title} | Careers`)
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
    await expect(page.getByText(updatedDescription, { exact: true })).toBeVisible()
    await dashboard.getByRole('button', { name: 'Close listing', exact: true }).click()
    await openJob()
    await expect(dashboard.getByRole('button', { name: 'Reopen listing', exact: true })).toBeVisible()

    const careersIndexResponse = await openTenantPage(page, `${seededSiteURL('legal')}/careers`, seededSiteHeaders('legal'))
    expect(careersIndexResponse?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0)
    const closedDetailResponse = await openTenantPage(page, `${seededSiteURL('legal')}/careers/${slug}`, seededSiteHeaders('legal'))
    expect(closedDetailResponse?.status()).toBe(404)
  } finally {
    await owner.close()
  }
})

test('a published seeded Careers role accepts a role-linked application in the existing inbox', async ({ page, browser }) => {
  const tenant = seededTenant('legal')
  const job = tenant.careerJobs.staffAttorney
  const baseURL = testBaseUrl()
  const owner = await browser.newContext()
  try {
    await loginAs(owner.request, baseURL, 'user-e2e-ncls-owner')
    await openTenantPage(page, `${seededSiteURL('legal')}/careers/${job.slug}`, seededSiteHeaders('legal'))
    await expect(page.getByRole('heading', { name: job.title, exact: true })).toBeVisible()
    await expect(page.getByText(/Remote · United States/)).toBeVisible()
    const detailSchema = await page.locator('script[type="application/ld+json"]').evaluateAll(scripts =>
      scripts.flatMap(script => {
        const parsed = JSON.parse(script.textContent ?? '{}') as { '@graph'?: Array<Record<string, unknown>> }
        return parsed['@graph'] ?? [parsed as Record<string, unknown>]
      }),
    )
    const jobPosting = detailSchema.find(node => node['@type'] === 'JobPosting')
    expect(jobPosting).toMatchObject({
      title: job.title,
      description: 'Represent clients and support the legal team.',
      datePosted: expect.any(String),
      employmentType: 'FULL_TIME',
      hiringOrganization: { '@id': expect.stringMatching(/#organization$/) },
      jobLocationType: 'TELECOMMUTE',
      applicantLocationRequirements: { '@type': 'Country', name: 'United States' },
      mainEntityOfPage: { '@id': expect.stringMatching(/#webpage$/) },
    })
    await openTenantPage(page, `${seededSiteURL('legal')}/careers`, seededSiteHeaders('legal'))
    const indexSchema = await page.locator('script[type="application/ld+json"]').evaluateAll(scripts =>
      scripts.flatMap(script => {
        const parsed = JSON.parse(script.textContent ?? '{}') as { '@graph'?: Array<Record<string, unknown>> }
        return parsed['@graph'] ?? [parsed as Record<string, unknown>]
      }),
    )
    expect(indexSchema.some(node => node['@type'] === 'JobPosting')).toBe(false)
    await openTenantPage(page, `${seededSiteURL('legal')}/careers/${job.slug}`, seededSiteHeaders('legal'))

    const malformedApplication = await page.evaluate(async () => {
      const response = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Careers Applicant',
          email: 'careers-malformed@playwright.example',
          message: 'This request has an invalid role identifier.',
          consent: true,
          career_job_slug: { invalid: true },
        }),
      })
      const body = await response.json() as { code?: string }
      return { status: response.status, code: body.code }
    })
    expect(malformedApplication).toEqual({ status: 400, code: 'CAREER_JOB_SLUG_INVALID' })
    const overlongApplication = await page.evaluate(async (careerJobSlug) => {
      const response = await fetch('/api/public/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Careers Applicant',
          email: 'careers-overlong@playwright.example',
          message: 'This request has an overlong role identifier.',
          consent: true,
          career_job_slug: careerJobSlug,
        }),
      })
      const body = await response.json() as { code?: string }
      return { status: response.status, code: body.code }
    }, `${job.slug}${'x'.repeat(CAREER_JOB_SLUG_MAX_LENGTH)}`)
    expect(overlongApplication).toEqual({ status: 400, code: 'CAREER_JOB_SLUG_INVALID' })
    await page.getByLabel(/your name/i).fill('Careers Applicant')
    await page.getByLabel(/email/i).fill(`careers-${Date.now()}@playwright.example`)
    await page.locator('[data-testid="inquiry-form"] textarea').fill('I am interested in applying for this position.')
    await page.getByRole('checkbox').check()
    const submission = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/public/contact'))
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    const response = await submission
    expect(response.status(), await response.text()).toBe(201)
    const { conversation_id } = await response.json() as { conversation_id: string }

    const transcriptResponse = await owner.request.get(`${baseURL}/api/messages/${encodeURIComponent(conversation_id)}`)
    expect(transcriptResponse.status(), await transcriptResponse.text()).toBe(200)
    const transcript = await transcriptResponse.json() as ConversationPage
    const application = transcript.entries.find(entry => entry.type === 'message' && entry.body?.includes('I am interested in applying for this position.'))
    expect(application?.body).toContain(`Position: ${job.title}`)
  } finally {
    await owner.close()
  }
})
