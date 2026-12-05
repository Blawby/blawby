import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { queryFirst } from '~/server/db'
import { readAgreementTemplate, saveAgreementPdf, saveAgreementTemplate } from '~/server/domain/agreement-templates'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { requireProductAccess } from '~/server/utils/location-access'
import { assertProductKind } from '~/shared/product-details'

/** Save the listing's own agreement template, or remove it with `text: null`; `asset_id` places an uploaded PDF instead (null removes it; with `text: null` the template goes too). Answers with the saved text read back. */
export default defineHandler(async event => {
  const organizationId = getRouterParam(event, 'organization_id'), productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) throw new HTTPError({ statusCode: 400, message: 'Organization ID and product ID are required' })
  const body = await readRequiredBody<{ text?: unknown; asset_id?: unknown }>(event)
  if ('asset_id' in body) {
    if (body.asset_id !== null && (typeof body.asset_id !== 'string' || !body.asset_id.trim())) throw new HTTPError({ statusCode: 400, message: 'asset_id must be a non-empty string or null', data: { code: 'VALIDATION_ERROR', field: 'asset_id' } })
    const { env, db, organization } = await requireProductAccess(event, organizationId, productId, { agreement_template: body.text ?? null })
    await saveAgreementPdf(db, { organizationId: organization.id, productId, assetId: body.asset_id, removeTemplate: body.text === null })
    return jsonResponse({ text: await readAgreementTemplate(env, db, organization.id, productId) })
  }
  // Removing takes an explicit `text: null`; a body without `text` is a mistake, not a removal.
  if (!('text' in body)) throw new HTTPError({ statusCode: 400, message: 'text is required: the template, or null to remove it', data: { code: 'VALIDATION_ERROR', field: 'text' } })
  const { env, db, session, organization } = await requireProductAccess(event, organizationId, productId, { agreement_template: body.text })
  const product = await queryFirst<{ kind: string }>(db, 'SELECT kind FROM products WHERE organization_id = ? AND id = ?', [organization.id, productId])
  if (!product) throw new HTTPError({ statusCode: 404, message: 'Product not found', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
  await saveAgreementTemplate(env, db, { organizationId: organization.id, userId: session.user.id, productId, kind: assertProductKind(product.kind), text: body.text })
  const saved = await readAgreementTemplate(env, db, organization.id, productId)
  if (saved !== body.text) throw new Error('The saved agreement template did not read back as written')
  return jsonResponse({ text: saved })
})
