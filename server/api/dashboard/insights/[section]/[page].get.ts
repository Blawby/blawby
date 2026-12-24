import { INSIGHTS_QUERY_KEYS } from '~/shared/insights-contract'
import { releasedApp } from '~/server/utils/app-version'
import { applicationLocale } from '~/server/utils/localization'
import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, readMemberPane } from '~/server/utils/dashboard-context'
import { insightsPane } from '~/server/domain/insights'
import { insightsPage } from '~/shared/insights'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  const value = (name: string) => {
    if (query[name] === undefined) return undefined
    if (typeof query[name] !== 'string') throw new HTTPError({ statusCode: 400, message: `${name} must be a string`, data: { code: 'INVALID_FILTER', field: name } })
    return query[name] as string
  }
  const pageId = `${getRouterParam(event, 'section')}/${getRouterParam(event, 'page')}`
  for (const name of INSIGHTS_QUERY_KEYS) value(name)
  const env = cloudflareEnv(event)
  const providerValues = insightsPage(pageId)?.section === 'marketing'
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const pane = insightsPane(slug, env.DB, applicationLocale(event), `/api/dashboard/insights/${pageId}`, event.url.searchParams, providerValues)!
  const page = await readMemberPane(event, pane)
  // The released app's filter knows only kinds and locations, and refuses a page with any other: it reads the page's own currency, which the note names.
  if (releasedApp(event) && 'filters' in page) {
    const { offering } = page.filters
    const currency = offering?.choices.find(choice => choice.param === 'currency')
    if (offering && currency) {
      const choices = offering.choices.filter(choice => choice !== currency)
      page.filters.offering = choices.length ? { ...offering, choices } : null
      page.note = [page.note, `${currency.legend}: ${currency.selected}`].filter(Boolean).join(' ')
    }
    // It requires each review's status; every review Insights lists is published, which it reads as null.
    if (page.list?.kind === 'reviews') return jsonResponse({ ...page, list: { ...page.list, reviews: page.list.reviews.map(review => ({ ...review, status: null })) } }, { headers: { 'cache-control': 'private, no-store' } })
  }
  return jsonResponse(page, { headers: { 'cache-control': 'private, no-store' } })
})
