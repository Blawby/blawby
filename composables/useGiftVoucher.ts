import type { GiftVoucher } from '~/server/domain/gift-vouchers'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { isRecord, publicApiMutation } from '~/utils/api-clients'

export type PublicGiftVoucher = Pick<GiftVoucher, 'title' | 'balance' | 'eligible_product_id' | 'eligible_product_slug' | 'eligible_product_title' | 'location_id' | 'location_title'> & { currency: CurrencyCode; redemption_path: string }

export function useGiftVoucher() {
  const { organization } = useTenantOrganization()
  const code = useState<string>(`gift-voucher:${organization.id}`, () => '')
  function lookup(voucherCode: string) {
    return publicApiMutation('/api/public/gift-vouchers/lookup', {
      method: 'POST', body: { voucher_code: voucherCode },
      validate: (value): value is PublicGiftVoucher => isRecord(value) && typeof value.title === 'string'
        && typeof value.balance === 'number' && isCurrencyCode(value.currency) && typeof value.location_id === 'string'
        && typeof value.location_title === 'string' && typeof value.redemption_path === 'string' && (value.eligible_product_id === null || typeof value.eligible_product_id === 'string'),
    })
  }
  return { code, lookup }
}
