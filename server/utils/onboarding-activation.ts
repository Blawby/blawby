import type { H3Event } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { firstExperienceSetupPath, firstHomeSetupPath, firstMenuSectionSetupPath, firstPracticeAreaPath } from '~/server/utils/dashboard-links'
import { activateOnboardingDraft } from '~/server/utils/onboarding-apply'
import { activateSessionOrganization } from '~/server/utils/session-organization'

/** Activates a saved website draft with its website private, makes it the session's organization and names the first thing its owner sets up. */
export async function activateOnboardingDraftAndRoute(event: H3Event, env: CloudflareEnv, db: D1Database, input: { userId: string; draftId: string; updated_at: string }) {
  const { first_menu_setup: firstMenuSetup, has_draft_products: hasDraftProducts, source_type: _sourceType, ...result } = await activateOnboardingDraft(env, db, {
    ...input,
    origin: event.req,
    initialVisibility: 'inactive',
    activateSession: organizationId => activateSessionOrganization(event, env, organizationId),
  })
  const slug = result.organization_slug
  let nextUrl = `/dashboard/${encodeURIComponent(slug)}`
  if (result.vertical === 'lodging') nextUrl = firstHomeSetupPath(slug)
  else if (firstMenuSetup) nextUrl = firstMenuSectionSetupPath(slug, result.location_id)
  else if (result.vertical === 'experience' && !hasDraftProducts) nextUrl = firstExperienceSetupPath(slug)
  else if (result.vertical === 'service') nextUrl = firstPracticeAreaPath(slug)
  return { ...result, next_url: nextUrl }
}
