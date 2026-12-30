import { slugifyTitle } from './slug'

/** The website address a business name makes. A name with no Latin letters or digits makes `website`; one nobody has typed yet makes none. */
export function onboardingSubdomainCandidate(name: string) {
  return slugifyTitle(name.normalize('NFKD').replace(/\p{M}/gu, '')).slice(0, 40).replace(/-+$/, '') || (name.trim() ? 'website' : '')
}

export function hasCompletedWebsiteSetup(organization: { onboarding_status: string }) {
  return organization.onboarding_status === 'active'
}

/** A website answers at its public address when it is Live and its setup is finished; `publicTenantVisibilitySql` is the same rule in SQL. */
export function isPublicWebsite(organization: { status: string; onboarding_status: string }) {
  return organization.status === 'active' && hasCompletedWebsiteSetup(organization)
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
