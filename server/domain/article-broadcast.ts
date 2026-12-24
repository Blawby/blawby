import { isDemoOrganization } from '~/shared/demo'
import { HTTPError } from 'nitro'
import { execute, queryAll, queryFirst, type DbClient } from '~/server/db'
import { renderNotificationEmail } from '~/server/emails/render'
import { articleAnnouncementMessage } from '~/server/notifications/guest-events'
import { getPlatformDomain } from '~/server/utils/dashboard-notification-links'
import { emailSender, isLogOnlyEmailProviderId, logOnlyEmailProviderId, shouldSendRealEmail } from '~/server/utils/email-delivery'
import { getResendClient, resendData } from '~/server/utils/resend'
import type { ProductNewsEnv } from '~/server/domain/product-news-contacts'
import { collectionArticlePath, isArticleCollection } from '~/utils/article-collections'
import { coverJoinSql } from '~/server/utils/content/cover'
import { renderContentBlocksToMarkdown, type ContentBlockRow } from '~/server/utils/content/documents'
import { stripLeadingTitleHeading } from '~/utils/markdown'
import { readNewsletterOrganization, requireNewsletter, newsletterDomain } from '~/server/domain/newsletter'
import { isPlatformSite } from '~/utils/site-routing'

export interface BroadcastEnv extends ProductNewsEnv {
  NUXT_PUBLIC_PLATFORM_DOMAIN?: string
  NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN?: string
  EMAIL_FROM?: string
}

/** Resend refuses a Broadcast whose `name` (its dashboard label) is longer than 70 characters. */
const RESEND_BROADCAST_NAME_MAX = 70

function broadcastName(title: string): string {
  return `Article: ${title}`.slice(0, RESEND_BROADCAST_NAME_MAX)
}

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

/** One published article, one provider Broadcast. Resend owns recipient expansion and send state. */
export async function sendArticleBroadcast(
  db: DbClient,
  env: BroadcastEnv,
  input: { organizationId: string; postId: string },
): Promise<ArticleBroadcastResult> {
  const organization = await readNewsletterOrganization(db, input.organizationId, env)
  const platform = isPlatformSite({ themeId: organization.theme_id })
  const newsletter = platform ? null : requireNewsletter(organization, env)
  const realEmail = !isDemoOrganization(organization) && shouldSendRealEmail(env)
  if (newsletter && realEmail) await newsletterDomain(env, newsletter, true)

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

  const siteOrigin = organization.public_url
  if (!siteOrigin) throw new HTTPError({ statusCode: 409, message: 'The business needs a published website address', data: { code: 'PUBLIC_URL_REQUIRED' } })
  const publicUrl = `${siteOrigin}${collectionArticlePath(article.collection, article.slug)}`
  const bodyMarkdown = await loadBroadcastBody(db, article, siteOrigin)
  const segmentId = newsletter?.segment_id ?? env.RESEND_PRODUCT_NEWS_SEGMENT_ID?.trim()
  const topicId = newsletter?.topic_id ?? env.RESEND_PRODUCT_NEWS_TOPIC_ID?.trim()
  if (realEmail && (!segmentId || !topicId)) throw new Error('RESEND_PRODUCT_NEWS_SEGMENT_ID and RESEND_PRODUCT_NEWS_TOPIC_ID are required to send a broadcast')
  // Resend substitutes its Topic-aware unsubscribe page for this placeholder
  // per recipient; Blawby's signed unsubscribe is for mail it sends itself.
  const announcement = articleAnnouncementMessage({
    organizationName: organization.name,
    title: article.title,
    summary: article.summary,
    bodyMarkdown,
    coverImageUrl: article.cover_public_url,
    articleUrl: publicUrl,
  })
  const rendered = await renderNotificationEmail(announcement, {
    platformDomain: getPlatformDomain(env),
    preferencesUrl: platform ? `${siteOrigin}/dashboard/account/profile/notifications` : null,
    unsubscribeUrl: '{{{RESEND_UNSUBSCRIBE_URL}}}',
  })

  const resend = realEmail ? await getResendClient(env) : null
  let recorded = await queryFirst<{ id: string; provider_broadcast_id: string | null; created_at: string }>(db,
    'SELECT id, provider_broadcast_id, created_at FROM broadcasts WHERE content_document_id = ?', [article.id])
  if (recorded && isLogOnlyEmailProviderId(recorded.provider_broadcast_id)) throw new HTTPError({ statusCode: 409, message: 'This article was already recorded as sent in an environment that does not deliver email', data: { code: 'ARTICLE_ALREADY_BROADCAST' } })
  if (!recorded) {
    // Save a provider draft before sending it. All callers then send the same Broadcast;
    // Resend refuses sending an already sent Broadcast, including concurrent requests.
    const providerId = resend
      ? (await resendData('broadcasts.create', () => resend.broadcasts.create({
        name: broadcastName(article.title), segmentId: segmentId!, topicId: topicId!,
        from: newsletter && organization ? `${organization.name.replace(/[<>\r\n]/g, '')} <${newsletter.from_email}>` : emailSender(env),
        subject: rendered.subject, ...(article.summary ? { previewText: article.summary } : {}),
        html: rendered.html, text: rendered.text,
      }))).id
      : logOnlyEmailProviderId('broadcast')
    const id = crypto.randomUUID()
    const created = await execute(db, `INSERT INTO broadcasts (id, content_document_id, category, provider_broadcast_id, created_at)
      VALUES (?, ?, 'product_news', ?, ?) ON CONFLICT (content_document_id) DO NOTHING`, [id, article.id, providerId, new Date().toISOString()])
    if (created.meta.changes === 0 && resend) await resendData('broadcasts.remove', () => resend.broadcasts.remove(providerId))
    recorded = await queryFirst(db, 'SELECT id, provider_broadcast_id, created_at FROM broadcasts WHERE content_document_id = ?', [article.id])
  }
  if (!recorded?.provider_broadcast_id) throw new HTTPError({ statusCode: 409, message: 'This article has an earlier broadcast without a provider identifier. Resolve it in the provider before sending.', data: { code: 'ARTICLE_BROADCAST_INVALID', post_id: article.id } })
  const providerBroadcastId = recorded.provider_broadcast_id
  if (resend) {
    const broadcast = await resendData('broadcasts.get', () => resend.broadcasts.get(providerBroadcastId))
    if (broadcast.status !== 'draft') throw new HTTPError({ statusCode: 409, message: `Article "${article.title}" was already sent or scheduled`, data: { code: 'ARTICLE_ALREADY_BROADCAST', post_id: article.id, provider_broadcast_id: providerBroadcastId } })
    await resendData('broadcasts.send', () => resend.broadcasts.send(providerBroadcastId))
  } else if (!isLogOnlyEmailProviderId(providerBroadcastId)) {
    throw new HTTPError({ statusCode: 409, message: 'This article has a real provider broadcast; this environment cannot send it', data: { code: 'ARTICLE_BROADCAST_ENVIRONMENT_MISMATCH' } })
  }
  const broadcastId = recorded.id
  const createdAt = recorded.created_at

  return {
    broadcast_id: broadcastId,
    post_id: article.id,
    title: article.title,
    public_url: publicUrl,
    provider_broadcast_id: providerBroadcastId,
    mode: realEmail ? 'provider' : 'log_only',
    created_at: createdAt,
  }
}
