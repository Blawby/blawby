import { isKnownBillingPlan, isNewSalePlan, type billingPlanActions } from '~/shared/billing-model'
import { isCurrencyCode } from '~/shared/currencies'

/** The plan Better Auth Stripe keeps and the services on it, as `/api/billing/status` answers them. */
export interface BillingStatus { can_update: boolean; actions: ReturnType<typeof billingPlanActions>; organization_id: string; plan: string; stripeCustomerId?: string; stripeSubscriptionId?: string; status?: string; periodEnd?: string; cancelAtPeriodEnd?: boolean; billingInterval?: 'month'; subscription_price?: { name: string; amount: number; currency: string; interval: 'month'; meters: string[]; trial: { end: string; missing_payment_method: 'cancel' | 'create_invoice' | 'pause' } | null }; usage: { homes: number }; scheduled_plan?: { plan: string; at: string } | null }
export const isBillingResponse = (value: unknown): value is { success: true; billing: BillingStatus } =>
  isRecord(value) && value.success === true && isRecord(value.billing) && typeof value.billing.organization_id === 'string' && isKnownBillingPlan(value.billing.plan)
  && typeof value.billing.can_update === 'boolean' && isRecord(value.billing.actions)
  && (value.billing.actions.label === null || typeof value.billing.actions.label === 'string') && typeof value.billing.actions.restore === 'boolean'
  && Array.isArray(value.billing.actions.changes) && value.billing.actions.changes.every(change => isRecord(change) && isNewSalePlan(change.plan) && (change.timing === 'immediate' || change.timing === 'period_end'))
  && isRecord(value.billing.usage) && Number.isSafeInteger(value.billing.usage.homes)
  && (value.billing.subscription_price === undefined || (isRecord(value.billing.subscription_price) && typeof value.billing.subscription_price.name === 'string' && Number.isSafeInteger(value.billing.subscription_price.amount) && isCurrencyCode(value.billing.subscription_price.currency) && value.billing.subscription_price.interval === 'month'
    && Array.isArray(value.billing.subscription_price.meters) && value.billing.subscription_price.meters.every(meter => typeof meter === 'string')
    && (value.billing.subscription_price.trial === null || (isRecord(value.billing.subscription_price.trial) && typeof value.billing.subscription_price.trial.end === 'string'
      && ['cancel', 'create_invoice', 'pause'].includes(String(value.billing.subscription_price.trial.missing_payment_method))))))
  && (value.billing.scheduled_plan === undefined || value.billing.scheduled_plan === null || (isRecord(value.billing.scheduled_plan) && isKnownBillingPlan(value.billing.scheduled_plan.plan) && typeof value.billing.scheduled_plan.at === 'string'))

export type Strategy = { item_id: string; amount: number; currency: string; interval: string; since: string }
export type Services = { managed_ads: { id: string; agreed_at: string } | null; strategy: Strategy | null }

const BRANDS: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex', discover: 'Discover', jcb: 'JCB', unionpay: 'UnionPay', diners: 'Diners' }
export const cardBrandLabel = (brand: string) => BRANDS[brand] ?? brand
