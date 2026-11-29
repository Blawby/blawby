import { HTTPError } from 'nitro'
import { execute, queryAll, queryFirst, type DbClient } from '~/server/db'
import { renderNotificationEmail } from '~/server/emails/render'
import { articleAnnouncementMessage } from '~/server/notifications/guest-events'
import { getPlatformOrganization } from '~/server/utils/platform-organization'
import { getPlatformDomain, platformOrigin } from '~/server/utils/dashboard-notification-links'
import { emailSender, logOnlyEmailProviderId, shouldSendRealEmail } from '~/server/utils/email-delivery'
import { getResendClient, resendData } from '~/server/utils/resend'
import { reconcileProductNewsContacts, type ProductNewsEnv } from '~/server/domain/product-news-contacts'
import { collectionArticlePath, isArticleCollection } from '~/utils/article-collections'
import { coverJoinSql } from '~/server/utils/content/cover'
import { renderContentBlocksToMarkdown, type ContentBlockRow } from '~/server/utils/content/documents'
import { stripLeadingTitleHeading } from '~/utils/markdown'

export interface BroadcastEnv extends ProductNewsEnv {
  NUXT_PUBLIC_PLATFORM_DOMAIN?: string
  EMAIL_FROM?: string
}

/** Resend refuses a Broadcast whose `name` (its dashboard label) is longer than 70 characters. */
const RESEND_BROADCAST_NAME_MAX = 70

interface BroadcastArticle {
  id: string
  title: string
  slug: string
  summary: string | null
  collection: string | null
  status: string
  visibility: string
  cover_public_url: string | null
}

export interface ArticleBroadcastResult {
  broadcast_id: string
  post_id: string
  title: string
  public_url: string
  provider_broadcast_id: string
  mode: 'provider' | 'log_only'
  /** Better Auth accounts the Product News Segment was reconciled against before sending; 0 where email is not delivered. */
  reconciled_users: number
  created_at: string
}

/**
 * The article's text, as the email reads it. Headings, prose and dividers are
 * the parts mail can carry; the leading image is already the email's hero, and
 * interactive blocks (FAQ, CTA, video) belong to the page the button opens.
 */
async function loadBroadcastBody(db: DbClient, article: BroadcastArticle, siteOrigin: string): Promise<string> {
  const blocks = await queryAll<Pick<ContentBlockRow, 'id' | 'type' | 'position' | 'level' | 'data_json'>>(db, `
    SELECT id, type, position, level, data_json
      FROM content_blocks
     WHERE document_id = ? AND parent_block_id IS NULL AND type IN ('heading', 'markdown', 'divider')
     ORDER BY position
  `, [article.id])
  // A site-relative link resolves against the page on the web and against nothing in a mail client.
  const body = stripLeadingTitleHeading(renderContentBlocksToMarkdown(blocks), article.title)
    .replace(/\]\(\/(?!\/)/g, `](${siteOrigin}/`)
    .trim()
  if (!body) throw new HTTPError({ statusCode: 422, message: `Article "${article.title}" has no text to send`, data: { code: 'ARTICLE_HAS_NO_TEXT', post_id: article.id } })
  return body
}

/**
 * Sends one published, listed platform article to the Product News Segment as
 * a Resend Broadcast, once.
 *
 * Only the platform organization may broadcast: the Segment is Blawby's own
 * subscribers. The Segment is reconciled with D1 first, so an account banned,
 * deleted, unverified or opted out since the last send is not mailed, then
 * Resend creates and sends the Broadcast in one call; recipient expansion,
 * Topic unsubscribes, queueing and delivery are Resend's. The `broadcasts`
 * row records that the article went out and is what refuses a second send.
 * Where email is not delivered (EMAIL_DELIVERY_MODE log_only) nothing reaches
 * Resend and the row carries a log-only id.
 */
export async function sendArticleBroadcast(
  db: DbClient,
  env: BroadcastEnv,
  input: { organizationId: string; postId: string },
): Promise<ArticleBroadcastResult> {
  if (input.organizationId !== (await getPlatformOrganization(db)).id) {
    throw new HTTPError({ statusCode: 403, message: 'Only the Blawby platform organization can send an article to Product News subscribers', data: { code: 'PLATFORM_ORGANIZATION_REQUIRED' } })
  }

  const article = await queryFirst<BroadcastArticle>(db, `
    SELECT p.id, p.title, p.slug, p.summary, (p.metadata_json ->> '$.collection') AS collection,
           p.status, p.visibility, cover_asset.public_url AS cover_public_url
      FROM content_documents p
      ${coverJoinSql('p')}
     WHERE p.id = ? AND p.organization_id = ? AND p.kind = 'article' AND p.row_role = 'root'
  `, [input.postId, input.organizationId])
  if (!article) throw new HTTPError({ statusCode: 404, message: `Article '${input.postId}' not found`, data: { code: 'ARTICLE_NOT_FOUND', post_id: input.postId } })
  if (article.status !== 'published' || article.visibility !== 'listed') {
    throw new HTTPError({ statusCode: 409, message: `Article "${article.title}" must be published and listed before it is sent`, data: { code: 'ARTICLE_NOT_PUBLISHED', post_id: article.id, status: article.status, visibility: article.visibility } })
  }
  if (!isArticleCollection(article.collection)) throw new Error(`Article ${article.id} has no article collection`)

  const sent = await queryFirst<{ provider_broadcast_id: string | null; created_at: string }>(db, 'SELECT provider_broadcast_id, created_at FROM broadcasts WHERE content_document_id = ?', [article.id])
  if (sent) {
    throw new HTTPError({ statusCode: 409, message: `Article "${article.title}" was already sent to subscribers on ${sent.created_at}`, data: { code: 'ARTICLE_ALREADY_BROADCAST', post_id: article.id, provider_broadcast_id: sent.provider_broadcast_id, created_at: sent.created_at } })
  }

  const siteOrigin = platformOrigin(env)
  const publicUrl = `${siteOrigin}${collectionArticlePath(article.collection, article.slug)}`
  const bodyMarkdown = await loadBroadcastBody(db, article, siteOrigin)

  let providerBroadcastId: string
  let reconciledUsers = 0
  if (shouldSendRealEmail(env)) {
    const segmentId = env.RESEND_PRODUCT_NEWS_SEGMENT_ID?.trim()
    const topicId = env.RESEND_PRODUCT_NEWS_TOPIC_ID?.trim()
    if (!segmentId || !topicId) throw new Error('RESEND_PRODUCT_NEWS_SEGMENT_ID and RESEND_PRODUCT_NEWS_TOPIC_ID are required to send a broadcast')

    const reconciliation = await reconcileProductNewsContacts(db, env)
    if (reconciliation.failures.length > 0) {
      throw new Error(`Product News reconciliation failed for ${reconciliation.failures.length} target(s); "${article.title}" was not sent: ${reconciliation.failures.map(failure => `${failure.target}: ${failure.error}`).join('; ')}`)
    }
    reconciledUsers = reconciliation.users

    // Resend substitutes its Topic-aware unsubscribe page for this placeholder
    // per recipient; Blawby's signed unsubscribe is for mail it sends itself.
    const rendered = await renderNotificationEmail(articleAnnouncementMessage({
      title: article.title,
      summary: article.summary,
      bodyMarkdown,
      coverImageUrl: article.cover_public_url,
      articleUrl: publicUrl,
    }), {
      platformDomain: getPlatformDomain(env),
      preferencesUrl: `${siteOrigin}/dashboard/account/profile/notifications`,
      unsubscribeUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}',
    })
    const broadcast = await resendData('broadcasts.create', () => getResendClient(env).broadcasts.create({
      name: `Article: ${article.title}`.slice(0, RESEND_BROADCAST_NAME_MAX),
      segmentId,
      topicId,
      from: emailSender(env),
      subject: article.title,
      ...(article.summary ? { previewText: article.summary } : {}),
      html: rendered.html,
      text: rendered.text,
      send: true,
    }))
    providerBroadcastId = broadcast.id
  } else {
    providerBroadcastId = logOnlyEmailProviderId('broadcast')
  }

  const broadcastId = crypto.randomUUID()
  const createdAt = new Date().toISOString()
  try {
    await execute(db, `INSERT INTO broadcasts (id, content_document_id, category, provider_broadcast_id, created_at) VALUES (?, ?, 'product_news', ?, ?)`,
      [broadcastId, article.id, providerBroadcastId, createdAt])
  } catch (error) {
    throw new Error(`Resend broadcast ${providerBroadcastId} for "${article.title}" was sent but not recorded: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  return {
    broadcast_id: broadcastId,
    post_id: article.id,
    title: article.title,
    public_url: publicUrl,
    provider_broadcast_id: providerBroadcastId,
    mode: shouldSendRealEmail(env) ? 'provider' : 'log_only',
    reconciled_users: reconciledUsers,
    created_at: createdAt,
  }
}
