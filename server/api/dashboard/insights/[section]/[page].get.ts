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
  const currency = releasedApp(event) ? page.filters.offering?.choices.find(choice => choice.param === 'currency') : undefined
  if (currency) {
    const choices = page.filters.offering!.choices.filter(choice => choice !== currency)
    page.filters.offering = choices.length ? { ...page.filters.offering!, choices } : null
    page.note = [page.note, `${currency.legend}: ${currency.options.find(option => option.value === currency.selected)!.label}`].filter(Boolean).join(' ')
  }
  return jsonResponse(page, { headers: { 'cache-control': 'private, no-store' } })
})
