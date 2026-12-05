import { isAPIError } from 'better-auth/api'
import { createAuth, type CloudflareEnv } from '~/server/utils/auth'
import { isSystemSubdomainSpent, platformHostname } from '~/server/utils/domains'
import { z } from 'zod'
import { LODGING_CONFIRMATION_MODES } from '~/shared/lodging-booking'
import { ONBOARDING_STEP_IDS, type OnboardingStepId } from '~/shared/onboarding-flow'
import { platformLocale } from '~/shared/platform-locales'
import { currencyForCountry, isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { isValidTimezone, singleTimezoneForCountry } from '~/utils/timezone'
import { getPhoneCountry } from '~/utils/phone'
import { ALL_VERTICALS } from '~/utils/vertical-copy'
import { isOnboardingSubdomain, onboardingSubdomainCandidate } from '~/server/utils/onboarding-drafts'

export interface OnboardingStep {
  id: OnboardingStepId
  canAdvance: boolean
  action?: 'commit'
}

export interface OnboardingFlow {
  subdomain_validation: 'pending' | 'available' | 'taken' | 'not_required'
  steps: OnboardingStep[]
  resumeStep: OnboardingStepId
  canSave: boolean
  canFinish: boolean
  proposedTimezone: string | null
  proposedCurrency: CurrencyCode | null
  includedDomain?: string
  subdomainError?: string
}

export const onboardingAnswers = z.object({
  vertical: z.enum(ALL_VERTICALS).nullable(),
  source: z.enum(['google_places', 'manual']).nullable(),
  placeId: z.string().nullable(),
  name: z.string(),
  subdomain: z.string().optional(),
  savedSubdomain: z.string().nullable().optional(),
  sourceLocale: z.string().nullable(),
  country: z.string(),
  timezone: z.string(),
  pausedStep: z.enum(ONBOARDING_STEP_IDS).optional(),
  currency: z.string().nullable(),
  confirmationMode: z.enum(LODGING_CONFIRMATION_MODES).nullish(),
})

export function proposedOnboardingSubdomain(answers: z.infer<typeof onboardingAnswers>) {
  return answers.savedSubdomain ?? (answers.subdomain ?? onboardingSubdomainCandidate(answers.name.trim())).trim().toLowerCase()
}

export function onboardingFlow(answers: z.infer<typeof onboardingAnswers>, options: { includedDomain?: string; subdomainTaken?: boolean } = {}): OnboardingFlow {
  const country = getPhoneCountry(answers.country)?.code ?? ''
  const proposedTimezone = singleTimezoneForCountry(country)
  const proposedCurrency = currencyForCountry(country)
  const zone = answers.timezone || proposedTimezone
  const timezoneKnown = isValidTimezone(zone)
  const name = answers.name.trim()
  const subdomain = proposedOnboardingSubdomain(answers)
  const validSubdomain = isOnboardingSubdomain(subdomain)

  const lodging = answers.vertical === 'lodging'
  const steps: OnboardingStep[] = [
    { id: 'type', canAdvance: answers.vertical !== null },
    { id: 'business', canAdvance: Boolean(name) && validSubdomain && !options.subdomainTaken && (answers.source === 'manual' || (
      answers.source === 'google_places' && Boolean(answers.placeId)
    )) },
    { id: 'location', canAdvance: Boolean(country) },
    ...(proposedTimezone ? [] : [{ id: 'timezone' as const, canAdvance: timezoneKnown }]),
    { id: 'language', canAdvance: answers.sourceLocale !== null && Boolean(platformLocale(answers.sourceLocale)) },
    { id: 'currency', canAdvance: isCurrencyCode(answers.currency ?? proposedCurrency), ...(lodging ? {} : { action: 'commit' as const }) },
    ...(lodging ? [{ id: 'booking' as const, canAdvance: Boolean(answers.confirmationMode), action: 'commit' as const }] : []),
  ]

  const subdomain_validation = answers.savedSubdomain ? 'not_required' : options.subdomainTaken === true ? 'taken' : options.subdomainTaken === false ? 'available' : 'pending'
  const firstIncomplete = steps.findIndex(step => !step.canAdvance)
  const paused = steps.findIndex(step => step.id === answers.pausedStep)
  const furthest = firstIncomplete === -1 ? steps.length - 1 : firstIncomplete
  return {
    steps, subdomain_validation,
    resumeStep: steps[paused === -1 ? furthest : Math.min(paused, furthest)]!.id,
    canSave: answers.vertical !== null,
    canFinish: firstIncomplete === -1 && subdomain_validation !== 'pending',
    proposedTimezone,
    proposedCurrency,
    includedDomain: options.includedDomain,
    subdomainError: options.subdomainTaken
      ? 'That website address is taken. Choose another.'
      : answers.subdomain?.trim() && !validSubdomain ? 'Start and end with a letter or number.' : undefined,
  }
}

/** The first read and later answers evaluate the same flow and organization slug rules. */
export async function readOnboardingFlow(env: CloudflareEnv, answers: z.infer<typeof onboardingAnswers>, options: { validateSubdomain: boolean } = { validateSubdomain: true }) {
  const slug = proposedOnboardingSubdomain(answers)
  let subdomainTaken: boolean | undefined
  if (options.validateSubdomain && answers.name.trim() && !answers.savedSubdomain && isOnboardingSubdomain(slug)) {
    try {
      await createAuth(env).api.checkOrganizationSlug({ body: { slug } })
      subdomainTaken = await isSystemSubdomainSpent(env, env.DB, slug)
    } catch (error) {
      if (!isAPIError(error) || error.body?.code !== 'ORGANIZATION_SLUG_ALREADY_TAKEN') throw error
      subdomainTaken = true
    }
  }
  const domain = platformHostname(env)
  return onboardingFlow(answers, { includedDomain: domain.includes('.') && !domain.includes(':') ? domain : undefined, subdomainTaken })
}
