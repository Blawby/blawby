import { cancelScheduledPublication, publicationInstant } from '~/server/domain/scheduled-publications'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { queryFirst } from '~/server/db'
import { loadMemberOrganizationRow } from '~/server/utils/location-access'
import { assertResourceAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { parsePublishTargets, publishPost } from '~/server/utils/social-publication'

/** The dashboard's publish: the same targets and the same result as publish_post. */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const postId = getRouterParam(event, 'post_id')
  if (!organizationId || !postId) return jsonResponse({ error: 'Organization ID and Post ID required' }, { status: 400 })

  const env = cloudflareEnv(event)
  const db = env.DB
  if (!db) return jsonResponse({ error: 'Database not available' }, { status: 500 })

  const session = await getAuthSession(event, env)
  if (!session?.user?.id) return jsonResponse({ error: 'Authentication required' }, { status: 401 })

  const body = await readStrictBody<{ updated_at: string; targets?: unknown; published_at?: string; schedule_channels?: unknown; cancel?: boolean }>(event,
    { updated_at: 'string', targets: 'unknown', published_at: 'string', schedule_channels: 'unknown', cancel: 'boolean' })
  if (!body.updated_at) return jsonResponse({ error: 'updated_at is required' }, { status: 400 })
  const organization = await loadMemberOrganizationRow(event, db, env, organizationId, session.user.id)
  if (!organization) return jsonResponse({ error: 'Organization not found or access denied' }, { status: 404 })

  const postScope = await queryFirst<{ location_id: string | null; timezone: string }>(db, `
    SELECT p.location_id, o.timezone FROM content_documents p JOIN organization o ON o.id = p.organization_id
     WHERE p.kind = 'social_post' AND p.row_role = 'root' AND p.id = ? AND p.organization_id = ?
     LIMIT 1
  `, [postId, organization.id])
  if (!postScope) return jsonResponse({ error: 'Post not found' }, { status: 404 })
  await assertResourceAccess(db, { ...memberAccessPrincipal(organization.membership, { env, event }), resourceLocationId: postScope.location_id })

  if (body.cancel) return jsonResponse(await cancelScheduledPublication(env, organization.id, postId, body.updated_at, 'social_post'))
  if (body.schedule_channels !== undefined && body.published_at === undefined) return jsonResponse({ error: 'Choose a publication date' }, { status: 400 })
  let targets = parsePublishTargets(body.targets)
  let published_at: string | undefined
  if (body.published_at !== undefined) {
    published_at = publicationInstant(body.published_at, postScope.timezone)
    if (body.schedule_channels !== undefined) {
      if (!Array.isArray(body.schedule_channels) || body.schedule_channels.some(channel => !targets.some(target => target.channel === channel))) {
        return jsonResponse({ error: 'Choose the destinations for this schedule' }, { status: 400 })
      }
      const selected = body.schedule_channels as string[]
      targets = targets.filter(target => selected.includes(target.channel))
      if (!targets.length) return jsonResponse({ error: 'Choose the destinations for this schedule' }, { status: 400 })
    }
  }
  const result = await publishPost(env, organization.id, postId, { expectedUpdatedAt: body.updated_at, targets, published_at }, session.user.id)
  if (result.ok) return jsonResponse(result)
  const failures = result.outcomes.filter(outcome => outcome.status === 'failed' || outcome.status === 'skipped')
  const query = new URLSearchParams({ publish_failure: failures.map(outcome => `${outcome.channel}:${outcome.code}`).join(',') })
  return jsonResponse({ ...result, failure_path: `/dashboard/${encodeURIComponent(organization.slug)}/website/posts/${encodeURIComponent(postId)}?${query}` })
})
