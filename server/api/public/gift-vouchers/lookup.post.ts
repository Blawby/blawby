import { defineHandler, HTTPError } from 'nitro'
import { readGiftVoucher, voucherCodeHash, voucherUnavailable } from '~/server/domain/gift-vouchers'
import { cloudflareEnv, jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { presentationForProduct } from '~/utils/product-presentation'
import { PUBLIC_PURCHASE_RATE_LIMIT_MESSAGE, publicPurchaseNetworkAllowed } from '~/server/utils/hourly-rate-limit'

export default defineHandler(async event => {
  const organizationId = event.context.organizationId as string | undefined
  if (!organizationId) throw new HTTPError({ statusCode: 404 })
  const { DB } = cloudflareEnv(event)
  if (!await publicPurchaseNetworkAllowed(DB, event)) throw new HTTPError({ statusCode: 429, message: PUBLIC_PURCHASE_RATE_LIMIT_MESSAGE })
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const hash = await voucherCodeHash(body.voucher_code)
  if (!hash) voucherUnavailable()
  const { title, balance, currency, eligible_product_id, eligible_product_slug, eligible_product_title, eligible_product_kind, location_id, location_title, location_slug } = await readGiftVoucher(DB, organizationId, hash)
  const path = eligible_product_kind === 'table' ? '/reservations'
    : eligible_product_kind && eligible_product_slug ? presentationForProduct({ kind: eligible_product_kind }).productPath(location_slug, eligible_product_slug)
      : '/'
  const redemption_path = path === '/' ? path : `${path}?${new URLSearchParams({ location_id })}`
  return jsonResponse({ title, balance, currency, eligible_product_id, eligible_product_slug, eligible_product_title, location_id, location_title, redemption_path },
    { headers: { 'cache-control': 'private, no-store' } })
})
