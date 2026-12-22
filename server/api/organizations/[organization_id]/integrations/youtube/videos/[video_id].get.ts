import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readIntegration } from '~/server/utils/organization-integrations'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { channelVideo, videoSummary, youtubeAccess } from '~/server/utils/youtube'

/**
 * What "Fill from YouTube" fills a video block from: the video, when YouTube is
 * connected and the video is on the connected channel; otherwise `video: null`,
 * which the editor says in the reader's words.
 */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const videoId = getRouterParam(event, 'video_id')
  if (!organizationId || !videoId) return jsonResponse({ error: 'Organization ID and video ID are required' }, { status: 400 })

  const { env, organization } = await requireOrganizationAccess(event, organizationId)
  if (!await readIntegration(env.DB, organization.id, 'youtube')) return jsonResponse({ video: null })
  const access = await youtubeAccess(env, organization.id)
  const video = await channelVideo(access.accessToken, access.channel_id, videoId)
  return jsonResponse({ video: video && videoSummary(video) })
})
