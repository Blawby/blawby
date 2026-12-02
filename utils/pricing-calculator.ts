import { platformText } from '~/shared/platform-locales'

export interface SlidingScaleRateResult {
  percentage: number
  rate: number
  standardRate: number
}

export const PRICING_CALCULATOR_SCHEMA = {
  type: 'object',
  properties: {
    note: { type: 'string' },
    rows: {
      type: 'array',
      items: {
        type: 'array',
        description: 'Household size, 250% income limit, 350% income limit, 400% income limit, in that order.',
        items: { type: ['number', 'string', 'null'] },
      },
    },
  },
} as const

export function pricingCalculatorColumns(locale = 'en'): string[] {
  return [platformText(locale, 'cms.household_size'), ...[250, 350, 400].map(percent => platformText(locale, 'cms.pricing_income_limit_percent', { percent }))]
}

export function pricingCalculatorConfig(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function pricingCalculatorTable(config: Record<string, unknown>): Record<string, unknown> {
  return config.table && typeof config.table === 'object' && !Array.isArray(config.table)
    ? config.table as Record<string, unknown>
    : { rows: config.rows, notice: '' }
}

export function pricingCalculatorRows(config: Record<string, unknown>): unknown[][] {
  const rows = pricingCalculatorTable(config).rows
  return Array.isArray(rows) ? rows.filter(Array.isArray).map(row => [...row]) : []
}

export function updatePricingCalculator(config: Record<string, unknown>, rows: unknown[][], note: string) {
  return config.table
    ? { ...config, note, table: { ...pricingCalculatorTable(config), rows } }
    : { ...config, note, rows }
}

/** An imported amount such as "$39,900". Anything that is not an amount is refused, never read as zero. */
export function parsePricingAmount(value: unknown, locale = 'en'): number {
  const digits = String(value ?? '').replace(/[^0-9.]/g, '')
  const amount = Number(digits)
  if (!/\d/.test(digits) || !Number.isFinite(amount)) throw new Error(platformText(locale, 'cms.pricing_invalid_amount', { value: JSON.stringify(value ?? null) }))
  return amount
}

export function calculateSlidingScaleRate(input: {
  householdSize: number
  income: number
  period: 'annual' | 'monthly'
  rows: unknown[][]
  rates?: { standard: number; at250: number; at350: number; at400: number }
  locale?: string
}): SlidingScaleRateResult {
  const locale = input.locale ?? 'en'
  if (!Number.isFinite(input.income)) throw new Error(platformText(locale, 'cms.invalid_household_income'))
  const rates = input.rates ?? { standard: 320, at250: 160, at350: 215, at400: 240 }
  const size = Math.min(8, Math.max(1, Math.trunc(input.householdSize)))
  const row = input.rows.find(candidate => Number(candidate[0]) === size) ?? input.rows[size - 1]
  if (!row) throw new Error(platformText(locale, 'cms.pricing_missing_household', { size }))
  const annualIncome = Math.max(0, input.income) * (input.period === 'monthly' ? 12 : 1)
  const limit250 = parsePricingAmount(row[1], locale)
  const limit350 = parsePricingAmount(row[2], locale)
  const limit400 = parsePricingAmount(row[3], locale)

  if (annualIncome <= limit250) return { percentage: 50, rate: rates.at250, standardRate: rates.standard }
  if (annualIncome <= limit350) return { percentage: 33, rate: rates.at350, standardRate: rates.standard }
  if (annualIncome <= limit400) return { percentage: 25, rate: rates.at400, standardRate: rates.standard }
  return { percentage: 0, rate: rates.standard, standardRate: rates.standard }
}
