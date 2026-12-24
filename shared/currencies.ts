/**
 * An ISO 4217 currency code. Which of them a business can charge in is
 * Stripe's to answer: a price, deposit or PaymentIntent in a currency Stripe
 * does not support for the connected account is refused by Stripe, and that
 * refusal reaches the caller.
 */
export type CurrencyCode = string

// The ISO 4217 codes of ECMA-402's `Intl.supportedValuesOf('currency')`, written out because Hermes, which runs the Expo app, does not implement it.
const ISO_CURRENCIES: ReadonlySet<string> = new Set([
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD', 'BDT', 'BGN', 'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BRL', 'BSD',
  'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY', 'COP', 'CRC', 'CUC', 'CUP', 'CVE', 'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN',
  'ETB', 'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF', 'GTQ', 'GYD', 'HKD', 'HNL', 'HRK', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IQD',
  'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW', 'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD', 'MAD',
  'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR', 'PAB',
  'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD', 'RUB', 'RWF', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SLL', 'SOS',
  'SRD', 'SSP', 'STN', 'SVC', 'SYP', 'SZL', 'THB', 'TJS', 'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU', 'UZS', 'VES',
  'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XCG', 'XDR', 'XOF', 'XPF', 'XSU', 'YER', 'ZAR', 'ZMW', 'ZWG', 'ZWL',
])

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && ISO_CURRENCIES.has(value)
}

// Stripe's minor units for API amounts: https://docs.stripe.com/currencies#zero-decimal
// Every currency not listed is two-decimal. ISK and UGX are zero-decimal
// currencies Stripe still represents with two decimals, so they stay at 2.
const STRIPE_ZERO_DECIMAL: ReadonlySet<string> = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
const STRIPE_THREE_DECIMAL: ReadonlySet<string> = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])

/** The number of decimals in a Stripe API amount of this currency. */
export function currencyFractionDigits(currency: CurrencyCode): 0 | 2 | 3 {
  if (!isCurrencyCode(currency)) throw new Error(`${currency} is not an ISO 4217 currency code`)
  return STRIPE_ZERO_DECIMAL.has(currency) ? 0 : STRIPE_THREE_DECIMAL.has(currency) ? 3 : 2
}

/** The least step between two amounts Stripe accepts: https://docs.stripe.com/currencies#special-cases and #three-decimal. */
export const stripeAmountStep = (currency: CurrencyCode): number => currency === 'ISK' || currency === 'UGX' ? 100 : STRIPE_THREE_DECIMAL.has(currency) ? 10 : 1

// Stripe's minimum charge amounts, in minor units: https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts
const STRIPE_MINIMUM_CHARGE: Readonly<Record<string, number>> = Object.freeze({
  USD: 50, AED: 200, ARS: 50, AUD: 50, BRL: 50, CAD: 50, CHF: 50, COP: 50, CZK: 1500, DKK: 250, EUR: 50, GBP: 30, HKD: 400, HUF: 17500, IDR: 50, ILS: 50, INR: 50,
  JPY: 50, KRW: 50, MXN: 1000, MYR: 200, NOK: 300, NZD: 50, PHP: 50, PLN: 200, RON: 200, RUB: 50, SEK: 300, SGD: 50, THB: 1000, ZAR: 50,
})

/** The least Stripe charges in this currency; one unit of any it states none for. */
export const stripeMinimumCharge = (currency: CurrencyCode): number => STRIPE_MINIMUM_CHARGE[currency] ?? 1

let currencyOptions: Array<{ label: string; value: CurrencyCode }> | undefined

/** Every currency as a labelled option, built on first read: naming the whole ISO list costs more than the Worker's startup can spend. */
export function currencyChoices(): Array<{ label: string; value: CurrencyCode }> {
  if (currencyOptions) return currencyOptions
  const names = new Intl.DisplayNames(['en'], { type: 'currency' })
  currencyOptions = [...ISO_CURRENCIES]
    .map(code => ({ label: `${names.of(code)} (${code})`, value: code }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'))
  return currencyOptions
}

/**
 * The currency a country's businesses price in, used to propose an initial
 * answer during onboarding from the country the owner entered. The owner
 * confirms or changes it on the currency step.
 */
const COUNTRY_CURRENCIES: Readonly<Record<string, CurrencyCode>> = Object.freeze({
  TH: 'THB',
  US: 'USD',
  GB: 'GBP',
  JP: 'JPY',
  AU: 'AUD',
  CA: 'CAD',
  SG: 'SGD',
  HK: 'HKD',
  MY: 'MYR',
  ID: 'IDR',
  PH: 'PHP',
  VN: 'VND',
  IN: 'INR',
  NZ: 'NZD',
  CH: 'CHF',
  // The euro area, plus the microstates and territories that use the euro under
  // monetary agreement.
  AD: 'EUR', AT: 'EUR', BE: 'EUR', CY: 'EUR', DE: 'EUR', EE: 'EUR', ES: 'EUR',
  FI: 'EUR', FR: 'EUR', GR: 'EUR', HR: 'EUR', IE: 'EUR', IT: 'EUR', LT: 'EUR',
  LU: 'EUR', LV: 'EUR', MC: 'EUR', ME: 'EUR', MT: 'EUR', NL: 'EUR', PT: 'EUR',
  SI: 'EUR', SK: 'EUR', SM: 'EUR', VA: 'EUR', XK: 'EUR',
})

/** The currency to propose for an ISO 3166-1 alpha-2 country, or null when there is none. */
export function currencyForCountry(country: string | null | undefined): CurrencyCode | null {
  if (typeof country !== 'string') return null
  return COUNTRY_CURRENCIES[country.trim().toUpperCase()] ?? null
}

/** The currencies the settings screen offers, the ones every payout market lists. */
export const SETTINGS_CURRENCIES: readonly CurrencyCode[] = ['USD', 'AUD', 'BRL', 'BGN', 'CAD', 'CLP', 'CNY', 'COP', 'CRC', 'CZK', 'DKK', 'EGP', 'AED', 'EUR', 'GHS', 'HKD', 'HUF', 'INR', 'IDR', 'ILS', 'JPY', 'KZT', 'KES', 'MYR', 'MXN', 'MAD', 'TWD', 'NZD', 'NOK', 'PEN', 'PHP', 'PLN', 'GBP', 'QAR', 'RON', 'SAR', 'SGD', 'ZAR', 'KRW', 'SEK', 'CHF', 'THB', 'TRY', 'UGX', 'UAH', 'UYU', 'VND']

const settingsCurrencySymbolKeys: Partial<Record<CurrencyCode, string>> = { BRL: 'brl_r', CZK: 'czk_k', DKK: 'dkk_kr', GHS: 'ghs_gh', HUF: 'huf_ft', IDR: 'idr_rp', KES: 'kes_ksh', MYR: 'myr_rm', NOK: 'nok_kr', PEN: 'pen_s', PLN: 'pln_z', RON: 'ron_lei', SAR: 'sar_sr', ZAR: 'zar_r', SEK: 'sek_kr', UGX: 'ugx_ush', UYU: 'uyu_u' }

export function settingsCurrencySymbolKey(code: CurrencyCode) {
  return settingsCurrencySymbolKeys[code] ?? code.toLowerCase()
}

/** The most of this amount Stripe can charge in one payment: whole steps of it, and nothing below the minimum. */
export function chargeableMinor(amountMinor: number, currency: string): number {
  if (!isCurrencyCode(currency)) throw new Error(`${currency} is not an ISO 4217 currency code`)
  const step = stripeAmountStep(currency)
  const whole = Math.floor(amountMinor / step) * step
  return whole >= stripeMinimumCharge(currency) ? whole : 0
}
