import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { prepareAgreementTemplate } from '~/server/domain/agreement-templates'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertProductEditorRole, authorizedProductQueries } from '~/server/utils/dashboard-editor-resources'

/** The listing's own agreement template text, or null when it has none: the membership, the offering it may edit and the file's key in one D1 batch, then the file. */
export default defineHandler(async event => {
  const organizationId = getRouterParam(event, 'organization_id'), productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) throw new HTTPError({ statusCode: 400, message: 'Organization ID and product ID are required' })
  const template = prepareAgreementTemplate({ sql: '(SELECT organization_id FROM editor_product)' }, productId)
  const authorized = authorizedProductQueries(productId, [{ query: 'SELECT id FROM editor_product', params: [] }, template.query])
  const { env, organization, rows } = await readDashboardMemberResources(event, organizationId, authorized.queries)
  await assertProductEditorRole(organization)
  const [offering, stored] = authorized.read(rows)
  if (offering!.results.length !== 1) throw new HTTPError({ statusCode: 404, message: 'Offering not found or access denied', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
  return jsonResponse({ text: await template.read(env, stored!) }, { headers: { 'cache-control': 'private, no-store' } })
})
