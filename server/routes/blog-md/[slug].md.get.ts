import { cloudflareEnv, textResponse } from '~/server/utils/api-response'
import {
  getPublishedTenantBlogPostBySlug, renderTenantBlogMarkdown, resolvePublicOrigin, } from '~/server/utils/platform-llm'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { assertExactCanonicalLocale } from '~/server/utils/localization'
import { formatTenantLocalePath } from '~/utils/tenant-locale-path'
import { tenantBlogPostPath } from '~/utils/tenant-blog-route'

/**
 * The markdown mirror of one blog article, for any site including Blawby's.
 * Blawby's used to answer at /blog-md/{category}/{slug}.md, because its
 * article path carried the category.
 */
export default defineHandler(async (event) => {
  if (!event.context.organizationId) return textResponse('Post not found\n', { status: 404 })

  const slugParam = getRouterParam(event, 'slug')
  const pathMatch = event.path?.match(/^\/blog-md\/(.+)\.md$/)
  const rawSlug = String(
    typeof slugParam === 'string' && slugParam.trim()
      ? slugParam
      : pathMatch?.[1]
      ?? '', ).trim()
  const slug = rawSlug.endsWith('.md') ? rawSlug.slice(0, -'.md'.length) : rawSlug
  if (!slug) return textResponse('Post not found\n', { status: 404 })

  const env = cloudflareEnv(event)
  const db = env.db
  if (!db) return textResponse('Database not available\n', { status: 500 })

  const organizationId = String(event.context.organizationId)
  const source = await getSourceLocale(db, organizationId)
  const locale = assertExactCanonicalLocale(getRouterParam(event, 'locale') ?? source)
  const post = await getPublishedTenantBlogPostBySlug(db, organizationId, slug, env, 'blog', locale)
  if (!post) return textResponse('Post not found\n', { status: 404 })

  return textResponse(renderTenantBlogMarkdown(post, resolvePublicOrigin(event),
    formatTenantLocalePath(tenantBlogPostPath(post.slug), locale, source),
    formatTenantLocalePath(`/blog-md/${encodeURIComponent(post.slug)}.md`, locale, source)), {}, 'text/markdown; charset=utf-8')
})
import { defineHandler } from 'nitro';
import { getRouterParam } from 'nitro/h3';
