import { platformText } from '~/shared/platform-locales'
import { HTTPError } from 'nitro'
import { INTEGRATION_SCOPES } from '~/shared/organization-settings'
import { isoDurationSeconds, youTubeWatchUrl } from '~/shared/youtube-video'
import { linkedAccountAccessToken, requireIntegrationAccount, type CloudflareEnv } from './auth'
import { hasOrganizationEntitlement } from './billing'
import { readIntegration } from './organization-integrations'

/**
 * The connected YouTube channel, read through the Google account linked for it
 * (YouTube Data API v3 and YouTube Analytics API). Better Auth holds and
 * refreshes the token; the organization stores only the channel id it chose.
 * Nothing here is stored: every read asks YouTube.
 */

const DATA_API = 'https://youtube.googleapis.com/youtube/v3'
const ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2/reports'

/** YouTube's refusal, with its own message and reason, as every integration reports a provider's failure. */
async function youtubeFetch(url: string, accessToken: string): Promise<Response> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
  if (response.ok) return response
  const text = await response.text()
  let error: { message?: string; errors?: Array<{ reason?: string }> } | undefined
  try {
    error = (JSON.parse(text) as { error?: typeof error }).error
  } catch {
    error = undefined
  }
  throw new HTTPError({
    statusCode: 502,
    message: `YouTube: ${error?.message ?? `${response.status} ${text.slice(0, 300)}`}`,
    data: { code: error?.errors?.[0]?.reason ?? 'YOUTUBE_ERROR', provider_status: response.status },
  })
}

const youtubeJson = async <T>(url: string, accessToken: string) => (await youtubeFetch(url, accessToken)).json() as Promise<T>
const query = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string | number] => entry[1] !== undefined).map(([key, value]) => [key, String(value)])).toString()

interface Thumbnails { [size: string]: { url: string } | undefined }
const thumbnail = (thumbnails: Thumbnails | undefined) =>
  (thumbnails?.maxres ?? thumbnails?.high ?? thumbnails?.medium ?? thumbnails?.default)?.url ?? null

export interface YouTubeChannel { channel_id: string; title: string; handle: string | null; thumbnail_url: string | null }

/** The channel the linked Google account signed in as; a Brand Account is chosen on Google's consent screen. */
export async function listChannels(accessToken: string): Promise<YouTubeChannel[]> {
  const data = await youtubeJson<{ items?: Array<{ id: string; snippet: { title: string; customUrl?: string; thumbnails?: Thumbnails } }> }>(
    `${DATA_API}/channels?${query({ part: 'snippet', mine: 'true', maxResults: 50 })}`, accessToken)
  return (data.items ?? []).map(item => ({
    channel_id: item.id, title: item.snippet.title, handle: item.snippet.customUrl ?? null, thumbnail_url: thumbnail(item.snippet.thumbnails),
  }))
}

interface VideoResource {
  id: string
  snippet: { channelId: string; title: string; description?: string; publishedAt: string; tags?: string[]; thumbnails?: Thumbnails }
  contentDetails: { duration: string }
  status: { privacyStatus: string }
}

export interface YouTubeVideoSummary {
  video_id: string
  title: string
  published_at: string
  /** ISO 8601, as YouTube reports it: PT1H2M3S. */
  duration: string
  privacy_status: string
  thumbnail_url: string | null
  url: string
}

export const videoSummary = (video: VideoResource): YouTubeVideoSummary => ({
  video_id: video.id, title: video.snippet.title, published_at: video.snippet.publishedAt, duration: video.contentDetails.duration,
  privacy_status: video.status.privacyStatus, thumbnail_url: thumbnail(video.snippet.thumbnails), url: youTubeWatchUrl(video.id),
})

async function readVideos(accessToken: string, ids: string[]): Promise<VideoResource[]> {
  if (!ids.length) return []
  const data = await youtubeJson<{ items?: VideoResource[] }>(`${DATA_API}/videos?${query({ part: 'snippet,contentDetails,status', id: ids.join(',') })}`, accessToken)
  return data.items ?? []
}

/** The channel's uploads, newest first, a page at a time. */
export async function listUploads(accessToken: string, channelId: string, page: { limit: number; pageToken?: string }) {
  const channel = await youtubeJson<{ items?: Array<{ contentDetails: { relatedPlaylists: { uploads?: string } } }> }>(
    `${DATA_API}/channels?${query({ part: 'contentDetails', id: channelId })}`, accessToken)
  const uploads = channel.items?.[0]?.contentDetails.relatedPlaylists.uploads
  if (!uploads) throw new HTTPError({ statusCode: 502, message: `YouTube returned no uploads playlist for channel ${channelId}.`, data: { code: 'YOUTUBE_ERROR' } })
  const items = await youtubeJson<{ items?: Array<{ contentDetails: { videoId: string } }>; nextPageToken?: string }>(
    `${DATA_API}/playlistItems?${query({ part: 'contentDetails', playlistId: uploads, maxResults: page.limit, pageToken: page.pageToken })}`, accessToken)
  const ids = (items.items ?? []).map(item => item.contentDetails.videoId)
  const videos = new Map((await readVideos(accessToken, ids)).map(video => [video.id, video]))
  return {
    videos: ids.flatMap(id => { const video = videos.get(id); return video ? [videoSummary(video)] : [] }),
    next_page_token: items.nextPageToken ?? null,
  }
}

export interface YouTubeCaption { caption_id: string; language: string; kind: 'standard' | 'asr' | 'forced'; name: string }

/** YouTube's trackKind; a forced track carries only some lines, so it is never a transcript. */
const captionKind = (trackKind: string): YouTubeCaption['kind'] => {
  const kind = trackKind.toLowerCase()
  if (kind === 'asr' || kind === 'forced' || kind === 'standard') return kind
  throw new HTTPError({ statusCode: 502, message: `YouTube returned an unknown caption trackKind: ${trackKind}`, data: { code: 'YOUTUBE_ERROR' } })
}

export async function listCaptions(accessToken: string, videoId: string): Promise<YouTubeCaption[]> {
  const data = await youtubeJson<{ items?: Array<{ id: string; snippet: { language: string; trackKind: string; name: string } }> }>(
    `${DATA_API}/captions?${query({ part: 'snippet', videoId })}`, accessToken)
  return (data.items ?? []).map(item => ({
    caption_id: item.id, language: item.snippet.language, kind: captionKind(item.snippet.trackKind), name: item.snippet.name,
  }))
}

/** One of the channel's videos, or null when it is not the channel's. */
export async function channelVideo(accessToken: string, channelId: string, videoId: string) {
  const [video] = await readVideos(accessToken, [videoId])
  return video && video.snippet.channelId === channelId ? video : null
}

/** One of the channel's videos with its chapters and caption tracks; 404 when it is not the connected channel's. */
export async function getVideo(accessToken: string, channelId: string, videoId: string) {
  const video = await channelVideo(accessToken, channelId, videoId)
  if (!video) {
    throw new HTTPError({ statusCode: 404, message: `Video ${videoId} is not on the connected YouTube channel.`, data: { code: 'YOUTUBE_VIDEO_NOT_FOUND', field: 'video_id' } })
  }
  const description = video.snippet.description ?? ''
  return {
    ...videoSummary(video), description, tags: video.snippet.tags ?? [],
    chapters: youtubeChapters(description, reportedDurationSeconds(video.contentDetails.duration)), captions: await listCaptions(accessToken, videoId),
  }
}

/** A caption track as plain paragraphs. */
export async function downloadCaption(accessToken: string, captionId: string): Promise<string> {
  return vttToText(await (await youtubeFetch(`${DATA_API}/captions/${encodeURIComponent(captionId)}?${query({ tfmt: 'vtt' })}`, accessToken)).text())
}

/**
 * The video's transcript: the owner's own captions in the site's language,
 * else any of their own, else YouTube's automatic captions.
 */
export async function getTranscript(accessToken: string, channelId: string, videoId: string, sourceLocale: string) {
  const { captions } = await getVideo(accessToken, channelId, videoId)
  const base = (language: string) => language.toLowerCase().split('-')[0]
  const standard = captions.filter(caption => caption.kind === 'standard')
  const track = standard.find(caption => base(caption.language) === base(sourceLocale)) ?? standard[0] ?? captions.find(caption => caption.kind === 'asr')
  if (!track) throw new HTTPError({ statusCode: 404, message: `Video ${videoId} has no captions yet.`, data: { code: 'YOUTUBE_CAPTIONS_NOT_FOUND', field: 'video_id' } })
  return { video_id: videoId, language: track.language, kind: track.kind, text: await downloadCaption(accessToken, track.caption_id) }
}

interface ReportResponse { columnHeaders?: Array<{ name: string }>; rows?: Array<Array<string | number>> }
const reportRows = (report: ReportResponse) => (report.rows ?? []).map(row =>
  Object.fromEntries((report.columnHeaders ?? []).map((header, index) => [header.name, row[index]])) as Record<string, string | number>)

const CHANNEL_METRICS = 'views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost'

/** The channel's numbers for the days, as YouTube Analytics reports them, and its ten most-viewed videos. */
export async function channelReport(accessToken: string, channelId: string, startDate: string, endDate: string, previous?: { startDate: string; endDate: string }) {
  const report = (params: Record<string, string | number>) => youtubeJson<ReportResponse>(
    `${ANALYTICS_API}?${query({ ids: `channel==${channelId}`, startDate, endDate, ...params })}`, accessToken)
  const [totals, days, top, prior] = await Promise.all([
    report({ metrics: CHANNEL_METRICS }),
    report({ metrics: CHANNEL_METRICS, dimensions: 'day', sort: 'day' }),
    report({ metrics: 'views,estimatedMinutesWatched', dimensions: 'video', sort: '-views', maxResults: 10 }),
    previous ? report({ ...previous, metrics: CHANNEL_METRICS, dimensions: 'day', sort: 'day' }) : undefined,
  ])
  const topRows = reportRows(top)
  const titles = new Map((await readVideos(accessToken, topRows.map(row => String(row.video)))).map(video => [video.id, video.snippet.title]))
  const number = (value: string | number | undefined) => value === undefined ? null : Number(value)
  const total = reportRows(totals)[0] ?? {}
  const daily = (result: ReportResponse) => reportRows(result).map(row => ({
    date: String(row.day), views: Number(row.views), estimated_minutes_watched: Number(row.estimatedMinutesWatched), average_view_duration: Number(row.averageViewDuration),
    subscribers_gained: Number(row.subscribersGained), subscribers_lost: Number(row.subscribersLost),
  }))
  return {
    totals: {
      views: number(total.views), estimated_minutes_watched: number(total.estimatedMinutesWatched), average_view_duration: number(total.averageViewDuration),
      subscribers_gained: number(total.subscribersGained), subscribers_lost: number(total.subscribersLost),
    },
    days: daily(days), previous_days: prior && daily(prior),
    top_videos: topRows.map(row => ({
      video_id: String(row.video), title: titles.get(String(row.video)) ?? null, views: Number(row.views), estimated_minutes_watched: Number(row.estimatedMinutesWatched),
    })),
  }
}

/**
 * The organization's connected channel and a token Better Auth keeps for it.
 * Not on the plan, not connected and an account that has not granted the
 * YouTube scopes are each refused with their reason.
 */
export async function youtubeAccess(env: CloudflareEnv, organizationId: string, locale = 'en') {
  if (!await hasOrganizationEntitlement(env, organizationId, 'managed_service')) {
    throw new HTTPError({ statusCode: 403, message: platformText(locale, 'cms.insights_youtube_requires_the_growth_plan'), data: { code: 'ENTITLEMENT_REQUIRED', entitlement: 'managed_service' } })
  }
  const integration = await readIntegration(env.DB, organizationId, 'youtube')
  if (!integration) {
    throw new HTTPError({ statusCode: 409, message: platformText(locale, 'cms.insights_youtube_is_not_connected_for_this_organization_connect_it_in_settings_connections_first'), data: { code: 'INTEGRATION_NOT_CONNECTED' } })
  }
  // The organization's own connection: the account it names may be another administrator's.
  await requireIntegrationAccount(env, integration.account_id, { userId: '', currentAccountId: integration.account_id, providerId: 'google', scopes: INTEGRATION_SCOPES.youtube, locale })
  const { accessToken } = await linkedAccountAccessToken(env, integration.account_id)
  return { accessToken, channel_id: integration.target_id, channel_title: integration.target_name }
}

/**
 * Chapters as YouTube makes them from a description: lines that start with a
 * timestamp, the first at 0:00, at least three, ascending, each at least ten
 * seconds long, the last ending with the video. A description that breaks the
 * rule has no chapters.
 * https://support.google.com/youtube/answer/9884579
 */
export function youtubeChapters(description: string, durationSeconds: number): Array<{ time: string; title: string }> {
  const chapters = description.split('\n').flatMap((line) => {
    const match = /^\s*\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?\s*(?:[-–—:|]\s*)?(\S.*)$/.exec(line)
    if (!match) return []
    const parts = match[1]!.split(':').map(Number)
    return [{ seconds: parts.reduce((total, part) => total * 60 + part, 0), title: match[2]!.trim() }]
  })
  if (chapters.length < 3 || chapters[0]!.seconds !== 0) return []
  if (chapters.some((chapter, index) => (chapters[index + 1]?.seconds ?? durationSeconds) - chapter.seconds < 10)) return []
  const pad = (value: number) => String(value).padStart(2, '0')
  return chapters.map(({ seconds, title }) => {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor(seconds / 60) % 60
    return { time: hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${pad(minutes)}:${pad(seconds % 60)}`, title }
  })
}

function reportedDurationSeconds(duration: string): number {
  const seconds = isoDurationSeconds(duration)
  if (seconds === null) throw new HTTPError({ statusCode: 502, message: `YouTube returned a duration that is not ISO 8601: ${duration}`, data: { code: 'YOUTUBE_ERROR' } })
  return seconds
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', '#39': '\'' }
const cueSeconds = (time: string) => time.split(':').map(Number).reduce((total, part) => total * 60 + part, 0)

/**
 * A WebVTT caption track as plain text: no timings, cue settings or tags.
 * Automatic captions repeat the previous line as each new one scrolls in, so a
 * line equal to the one before it in a cue that follows on without a gap is
 * dropped. A pause of two seconds or more
 * between cues starts a new paragraph.
 */
export function vttToText(vtt: string): string {
  const paragraphs: string[][] = [[]]
  let previousEnd: number | null = null
  let previousLine = ''
  for (const block of vtt.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const timing = lines.findIndex(line => line.includes('-->'))
    if (timing < 0) continue
    const [start, end] = lines[timing]!.split('-->').map(part => cueSeconds(part.trim().split(/\s+/)[0]!))
    if (previousEnd !== null && start! - previousEnd >= 2 && paragraphs.at(-1)!.length) paragraphs.push([])
    // Only a cue that follows on without a gap repeats a rolling line; the same words later were said again.
    if (previousEnd !== null && start! > previousEnd) previousLine = ''
    previousEnd = end!
    for (const raw of lines.slice(timing + 1)) {
      const line = raw.replace(/<[^>]*>/g, '').replace(/&(#39|[a-z]+);/g, (entity, name: string) => ENTITIES[name] ?? entity).replace(/\s+/g, ' ').trim()
      if (!line || line === previousLine) continue
      previousLine = line
      paragraphs.at(-1)!.push(line)
    }
  }
  return paragraphs.filter(paragraph => paragraph.length).map(paragraph => paragraph.join(' ')).join('\n\n')
}
