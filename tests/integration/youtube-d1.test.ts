import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { handleAnalyticsTools } from '../../server/utils/mcp-tools/analytics.ts'
import type { McpExecutorContext } from '../../server/utils/mcp-tools/execution.ts'
import { INTEGRATION_SCOPES } from '../../shared/organization-settings.ts'
import { applySchema } from './support/schema.ts'

/**
 * The YouTube tools against real local D1 and Better Auth's linked account,
 * with YouTube's Data and Analytics APIs replaced at their HTTP boundary by a
 * fixture that answers as their documented endpoints do and records what it
 * was asked.
 */

const CHANNEL = 'UCchannel0000000000000001'
const UPLOADS = 'UUchannel0000000000000001'
const OTHER_CHANNEL = 'UCchannel0000000000000002'

const video = (id: string, channelId: string, title: string, publishedAt: string, description = '') => ({
  id,
  snippet: { channelId, title, description, publishedAt, tags: ['blawby'], thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } } },
  contentDetails: { duration: 'PT21M4S' },
  status: { privacyStatus: 'public' },
})
const VIDEOS = new Map([
  ['newVideo001', video('newVideo001', CHANNEL, 'Moving my site onto Blawby', '2026-11-28T17:00:00Z', 'The whole move.\n\n0:00 Intro\n2:30 The video\n10:00 The article')],
  ['oldVideo001', video('oldVideo001', CHANNEL, 'An older video', '2026-10-01T17:00:00Z')],
  ['strangers01', video('strangers01', OTHER_CHANNEL, 'Someone else', '2026-11-01T17:00:00Z')],
])
const CAPTIONS = [
  { id: 'cap-asr', snippet: { language: 'en', trackKind: 'asr', name: '' } },
  { id: 'cap-forced', snippet: { language: 'en', trackKind: 'forced', name: 'Signs' } },
  { id: 'cap-es', snippet: { language: 'es', trackKind: 'standard', name: 'Español' } },
  { id: 'cap-en', snippet: { language: 'en-US', trackKind: 'standard', name: 'English' } },
]

test('YouTube tools: list, read and transcript for the connected channel; refusals for another channel, no connection and a missing scope', { timeout: 120_000 }, async (t) => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'youtube-proof', compatibilityDate: '2024-11-01', manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1' } } } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
    const later = Math.floor(Date.now() / 1000) + 60 * 60
    for (const organization of ['org', 'unconnected']) {
      await run('INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES (?, ?, ?, \'USD\', \'UTC\')', organization, organization, organization)
      await run('INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES (?, ?, \'en\', 1, \'published\')', `${organization}-en`, organization)
      await run('INSERT INTO subscription (id, plan, referenceId, status) VALUES (?, \'growth\', ?, \'active\')', `sub-${organization}`, organization)
    }
    await run('INSERT INTO user (id, name, email) VALUES (\'owner\', \'Owner\', \'owner@proof.example\')')
    await run('INSERT INTO account (id, accountId, providerId, userId, accessToken, accessTokenExpiresAt, scope) VALUES (\'google-account\', \'google-subject\', \'google\', \'owner\', \'yt-token\', ?, ?)', later, INTEGRATION_SCOPES.youtube.join(','))
    await run('INSERT INTO organization_integrations (id, organization_id, provider, account_id, target_id, target_name, revision) VALUES (\'yt\', \'org\', \'youtube\', \'google-account\', ?, \'Paul Chris Luke\', \'rev\')', CHANNEL)
    const env = { DB: db, BETTER_AUTH_URL: 'https://proof.example', BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', STRIPE_SECRET_KEY: 'sk_test_local_d1_no_stripe_requests', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example' } as CloudflareEnv

    const requests: URL[] = []
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      requests.push(url)
      assert.equal(url.hostname, 'youtube.googleapis.com')
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer yt-token')
      const path = url.pathname.replace('/youtube/v3/', '')
      const params = url.searchParams
      if (path === 'channels') return Response.json({ items: [{ id: CHANNEL, contentDetails: { relatedPlaylists: { uploads: UPLOADS } } }] })
      if (path === 'playlistItems') {
        assert.equal(params.get('playlistId'), UPLOADS)
        return params.get('pageToken') === 'page-2'
          ? Response.json({ items: [{ contentDetails: { videoId: 'oldVideo001' } }] })
          : Response.json({ items: [{ contentDetails: { videoId: 'newVideo001' } }], nextPageToken: 'page-2' })
      }
      if (path === 'videos') return Response.json({ items: params.get('id')!.split(',').flatMap(id => VIDEOS.get(id) ?? []) })
      if (path === 'captions') return Response.json({ items: params.get('videoId') === 'newVideo001' ? CAPTIONS : [] })
      if (path.startsWith('captions/')) {
        assert.equal(params.get('tfmt'), 'vtt')
        if (path !== 'captions/cap-en') return Response.json({ error: { code: 403, message: 'The permissions associated with the request are not sufficient to download the caption track.', errors: [{ reason: 'forbidden' }] } }, { status: 403 })
        return new Response('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nWelcome to the move.\n\n00:00:02.000 --> 00:00:04.000\nIt starts with a video.\n')
      }
      throw new Error(`Unexpected request ${url}`)
    })

    const tool = (toolName: string, args: Record<string, unknown> = {}, organizationId = 'org') => handleAnalyticsTools({
      toolName, args, organization: { env, db, organizationId, userId: 'owner', role: 'owner', isPlatformAdmin: false, scopes: [] } as unknown as McpExecutorContext['organization'],
    } as McpExecutorContext)

    // Newest first, a page at a time, each video in the documented shape.
    const first = await tool('list_youtube_videos', { limit: 1 }) as { channel_id: string; videos: Array<Record<string, unknown>>; next_page_token: string | null }
    assert.deepEqual(first, {
      channel_id: CHANNEL, next_page_token: 'page-2',
      videos: [{ video_id: 'newVideo001', title: 'Moving my site onto Blawby', published_at: '2026-11-28T17:00:00Z', duration: 'PT21M4S', privacy_status: 'public', thumbnail_url: 'https://i.ytimg.com/vi/newVideo001/hqdefault.jpg', url: 'https://www.youtube.com/watch?v=newVideo001' }],
    })
    const second = await tool('list_youtube_videos', { limit: 1, page_token: 'page-2' }) as typeof first
    assert.deepEqual([second.videos.map(item => item.video_id), second.next_page_token], [['oldVideo001'], null])

    // One video, its chapters from the description and its caption tracks.
    const read = await tool('get_youtube_video', { video_id: 'newVideo001' }) as Record<string, unknown>
    assert.deepEqual(read.chapters, [{ time: '00:00', title: 'Intro' }, { time: '02:30', title: 'The video' }, { time: '10:00', title: 'The article' }])
    assert.deepEqual(read.captions, [
      { caption_id: 'cap-asr', language: 'en', kind: 'asr', name: '' },
      { caption_id: 'cap-forced', language: 'en', kind: 'forced', name: 'Signs' },
      { caption_id: 'cap-es', language: 'es', kind: 'standard', name: 'Español' },
      { caption_id: 'cap-en', language: 'en-US', kind: 'standard', name: 'English' },
    ])
    assert.equal(read.description, VIDEOS.get('newVideo001')!.snippet.description)

    // The owner's own track in the site's language, not the automatic one or another language.
    assert.deepEqual(await tool('get_youtube_transcript', { video_id: 'newVideo001' }), { video_id: 'newVideo001', language: 'en-US', kind: 'standard', text: 'Welcome to the move. It starts with a video.' })
    assert.ok(requests.some(url => url.pathname.endsWith('/captions/cap-en')))
    assert.ok(!requests.some(url => url.pathname.endsWith('/captions/cap-asr') || url.pathname.endsWith('/captions/cap-es') || url.pathname.endsWith('/captions/cap-forced')))

    // Another channel's video, a video without captions, no connection and a missing scope are each refused.
    await assert.rejects(tool('get_youtube_video', { video_id: 'strangers01' }), (error: unknown) => HTTPError.isError(error) && error.status === 404 && error.data?.code === 'YOUTUBE_VIDEO_NOT_FOUND')
    await assert.rejects(tool('get_youtube_transcript', { video_id: 'oldVideo001' }), (error: unknown) => HTTPError.isError(error) && error.status === 404 && error.data?.code === 'YOUTUBE_CAPTIONS_NOT_FOUND')
    const before = requests.length
    await assert.rejects(tool('list_youtube_videos', {}, 'unconnected'), (error: unknown) => HTTPError.isError(error) && error.status === 409 && error.data?.code === 'INTEGRATION_NOT_CONNECTED')
    await run('UPDATE account SET scope = ? WHERE id = \'google-account\'', INTEGRATION_SCOPES['google-analytics'].join(','))
    await assert.rejects(tool('list_youtube_videos'), (error: unknown) => HTTPError.isError(error) && error.status === 403 && /has not granted .*youtube\.readonly.* Connect it again/.test(error.message))
    assert.equal(requests.length, before, 'a refused call never reaches YouTube')
  } finally {
    await runtime.dispose()
  }
})
