import type { GiftVoucher } from '~/server/domain/gift-vouchers'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { isRecord, publicApiMutation } from '~/utils/api-clients'

export type PublicGiftVoucher = Pick<GiftVoucher, 'title' | 'balance' | 'eligible_product_id' | 'eligible_product_slug' | 'eligible_product_title' | 'location_id' | 'location_title'> & { currency: CurrencyCode; redemption_path: string }

export interface VoucherCheckout { currency: CurrencyCode; due_minor: number; voucher_minor: number; card_minor: number; /** Tax is calculated at checkout, from the address the guest gives there. */ tax_at_checkout: boolean }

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
  /** What the voucher pays of a booking, and what is left for a card. */
  async function apply(voucherCode: string, purchase: Record<string, unknown>) {
    const { checkout } = await publicApiMutation('/api/public/gift-vouchers/lookup', {
      method: 'POST', body: { voucher_code: voucherCode, purchase },
      validate: (value): value is { checkout: VoucherCheckout } => isRecord(value) && isRecord(value.checkout) && isCurrencyCode(value.checkout.currency)
        && typeof value.checkout.tax_at_checkout === 'boolean'
        && [value.checkout.due_minor, value.checkout.voucher_minor, value.checkout.card_minor].every(Number.isSafeInteger),
    })
    return checkout
  }
  return { code, lookup, apply }
}
