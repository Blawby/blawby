import type { OrganizationVertical } from '~/utils/vertical-copy'
import type { PhoneCountry } from '~/utils/phone'
import type { LodgingBookingChoice } from '~/shared/lodging-booking'
import type { CurrencyCode } from '~/shared/currencies'

export function hasCompletedWebsiteSetup(organization: { onboarding_status: string }) {
  return organization.onboarding_status === 'active'
}

export const WEBSITE_ONBOARDING_PATH = '/dashboard/onboarding'
export const WEBSITE_ONBOARDING_EXIT_PATH = '/dashboard/account/profile/organizations'
export const WEBSITE_ONBOARDING_CREATE_ACTION = { label: 'Set up your website', to: WEBSITE_ONBOARDING_PATH } as const
export const WEBSITE_ONBOARDING_RESUME_ACTION = { label: 'Continue website setup', to: WEBSITE_ONBOARDING_PATH } as const
export type WebsiteSetupAction = WebsiteOnboardingResumeAction & { kind: 'create' | 'resume' }

export interface WebsiteOnboardingResumeAction {
  label: string
  to: typeof WEBSITE_ONBOARDING_PATH
}

export const ONBOARDING_STEP_IDS = ['type', 'business', 'location', 'timezone', 'language', 'currency', 'booking'] as const
export type OnboardingStepId = typeof ONBOARDING_STEP_IDS[number]

export interface OnboardingStepField {
  key: 'name' | 'subdomain' | 'country' | 'streetAddress' | 'addressLine2' | 'city' | 'region' | 'postalCode' | 'timezone' | 'sourceLocale' | 'currency'
  label: string
  description?: string
}

export interface OnboardingStep {
  id: OnboardingStepId
  title: string
  detail?: string
  fields: OnboardingStepField[]
  nextLabel: string
  canAdvance: boolean
  action?: 'commit'
}

interface OnboardingChoice {
  value: string
  label: string
  description?: string
  icon: string
}

export const ONBOARDING_SUBDOMAIN_VALIDATION_STATES = ['pending', 'available', 'taken', 'not_required'] as const
export type OnboardingSubdomainValidation = typeof ONBOARDING_SUBDOMAIN_VALIDATION_STATES[number]

export interface OnboardingFlow {
  subdomain_validation: OnboardingSubdomainValidation
  steps: OnboardingStep[]
  resumeStep: OnboardingStepId
  canSave: boolean
  canFinish: boolean
  exitLabel: string
  backLabel: string
  proposedTimezone: string | null
  proposedCurrency: CurrencyCode | null
  includedDomain?: string
  subdomainError?: string
  neutralWebsiteExample: { name: string; image: string }
  businessLookup: { importLabel: string; manualLabel: string; searchPlaceholder: string }
  countries: PhoneCountry[]
  currencies: Array<{ value: CurrencyCode; label: string }>
  timezones: Array<{ value: string; label: string }>
  bookingChoices: LodgingBookingChoice[]
  languages: OnboardingChoice[]
  businessTypes: Array<OnboardingChoice & {
    value: OrganizationVertical
    example: { name: string; image: string }
  }>
}
