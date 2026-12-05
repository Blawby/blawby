<template>
  <!--
    One article, on every template and in every collection: a blog post on
    Saya, an article on Blawby, a post or a doc on Blawby's own site. The
    template's layout is the chrome around it and its design tokens are the
    only other difference.
  -->
  <div :data-collection="collection" :class="hasToc ? 'xl:grid xl:grid-cols-[minmax(0,1fr)_240px] xl:gap-10' : undefined">
    <div class="min-w-0">
      <div class="flex flex-wrap items-start justify-between gap-x-4">
        <ArticleBreadcrumb :crumbs="breadcrumbs" />
        <a v-if="markdownPath" :href="markdownPath" type="text/markdown" class="mb-6 inline-flex items-center gap-1.5 text-sm text-muted no-underline transition-colors hover:text-default">
          <PlatformIcon name="file-text" class="size-4 shrink-0" />
          {{ t('site.posts.view_markdown') }}
        </a>
      </div>

      <div ref="articleBodyRef" data-parity-section="article-content">
        <BlogArticleRenderer
          :title="post.title"
          :excerpt="post.excerpt"
          :published-at="post.published_at"
          :updated-at="post.updated_at"
          :author-name="authorName"
          :author-image="post.author?.image ?? null"
          :organization-name="organizationName"
          :blocks="post.content_blocks"
          :site="site.slug"
        >
          <template #before-content>
            <p v-if="earlierUpdate && latestUpdate" class="mb-8 rounded-lg border border-default bg-elevated/50 px-4 py-3 text-sm text-muted" data-parity-section="earlier-update">
              {{ t('site.posts.earlier_update', { organization: organizationName }) }}
              <NuxtLink :to="latestUpdate.path" class="font-medium text-primary underline underline-offset-4">{{ t('site.posts.earlier_update_link', { organization: organizationName }) }}</NuxtLink>.
            </p>
            <ArticleToc v-if="hasToc" :headings="tocHeadings" :document-only="isMcpToolReferencePath(route.path)" collapsible class="mb-8 xl:hidden" />
          </template>
        </BlogArticleRenderer>
      </div>

      <p v-if="latestUpdate && !isUpdate" class="mt-10 text-sm text-muted" data-parity-section="latest-update">
        {{ t('site.posts.latest_update', { organization: organizationName }) }}
        <NuxtLink :to="latestUpdate.path" class="font-medium text-primary underline underline-offset-4">{{ t('site.posts.latest_update_link') }}</NuxtLink>.
      </p>

      <nav v-if="previousArticle || nextArticle" :aria-label="indexLabel" class="mt-12 grid gap-6 border-t border-default pt-6 sm:grid-cols-2">
        <NuxtLink v-if="previousArticle" :to="previousArticle.path" class="group flex min-w-0 flex-initial flex-col gap-1 no-underline">
          <span class="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{{ t('site.posts.previous') }}</span>
          <span class="flex w-full min-w-0 items-center gap-1.5 text-lg font-semibold text-default group-hover:text-primary">
            <PlatformIcon name="arrow-left" class="size-4 shrink-0" />
            <span class="min-w-0 break-words">{{ previousArticle.title }}</span>
          </span>
        </NuxtLink>
        <span v-else />
        <NuxtLink v-if="nextArticle" :to="nextArticle.path" class="group flex min-w-0 flex-initial flex-col items-start gap-1 sm:items-end sm:text-right no-underline">
          <span class="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{{ t('site.posts.next') }}</span>
          <span class="flex w-full min-w-0 items-center gap-1.5 text-lg font-semibold text-default group-hover:text-primary">
            <span class="min-w-0 break-words">{{ nextArticle.title }}</span>
            <PlatformIcon name="arrow-right" class="size-4 shrink-0" />
          </span>
        </NuxtLink>
      </nav>

      <section v-if="relatedArticles.length" :aria-labelledby="relatedHeadingId" class="mt-16 border-t border-default pt-10" data-parity-section="related-articles">
        <h2 :id="relatedHeadingId" class="text-xl font-semibold text-highlighted">{{ t('site.posts.related') }}</h2>
        <div class="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          <ArticleCard v-for="item in relatedArticles" :key="item.id" :article="item" compact />
        </div>
      </section>
    </div>

    <aside v-if="hasToc" class="hidden xl:block">
      <ArticleToc :headings="tocHeadings" />
    </aside>
  </div>
</template>

<script setup lang="ts">
import { shallowRef } from 'vue'
import ArticleBreadcrumb from '~/components/blog/ArticleBreadcrumb.vue'
import ArticleCard from '~/components/blog/ArticleCard.vue'
import ArticleToc from '~/components/blog/ArticleToc.vue'
import BlogArticleRenderer from '~/components/blog/BlogArticleRenderer.vue'
import { decodeHtmlEntities, headingAnchor, markdownHeadings, type MarkdownHeading } from '~/utils/markdown'
import { resolveSocialImageUrl } from '~/utils/social-metadata'
import { tenantBlogPostPath } from '~/utils/tenant-blog-route'
import { ARTICLE_COLLECTIONS, type ArticleCollection } from '~/utils/article-collections'
import { isMcpToolReferencePath } from '~/shared/public-locale-routes'
import { categoryTrail } from '~/composables/usePublishedArticles'

const props = defineProps<{ collection: ArticleCollection }>()

const route = useRoute()
const { t, localePath } = useI18n()
const { organization } = useTenantOrganization()
const { site } = organization
const locale = useState<string>('public-locale', () => 'en')

const slug = computed(() => String(route.params.slug || '').trim())
if (!slug.value) throw createError({ statusCode: 404, statusMessage: 'Article not found' })
const post = await usePublishedArticle(props.collection, slug)
const { readingOrder: articles, categories } = await usePublishedArticles(props.collection)

const organizationName = organization.name
const authorName = computed(() => post.value.author?.name ?? null)
// Each collection's index is at its own prefix on every site; only a blog article's own path varies (/blog or /article).
const indexPath = computed(() => localePath(ARTICLE_COLLECTIONS[props.collection].pathPrefix))
const indexLabel = computed(() => props.collection === 'docs' ? t('site.footer.docs') : t('site.footer.blog'))
const articlePath = computed(() => localePath(tenantBlogPostPath(post.value.slug, props.collection)))
// The article's Markdown mirror (server/routes/{collection}-md), for readers and assistants that want the text without the page.
const markdownPath = computed(() => post.value.visibility !== 'listed' ? null : localePath(`/${props.collection}-md/${encodeURIComponent(post.value.slug)}.md`))
useHead(() => ({ link: markdownPath.value ? [{ rel: 'alternate', type: 'text/markdown', href: markdownPath.value }] : [] }))
// The index, the article's category, the article: the category is a page of its own.
const breadcrumbs = computed(() => [
  { name: indexLabel.value, url: indexPath.value },
  // Every category above the article's own, then its own.
  ...(post.value.category ? categoryTrail(categories.value, post.value.category.id).map(crumb => ({ name: crumb.name, url: crumb.path })) : []),
  { name: post.value.title, url: articlePath.value },
])

// Previous and next walk the collection in the order the sidebar reads it: each category's articles, then its subcategories'.
const currentIndex = computed(() => articles.value.findIndex(item => item.id === post.value.id || item.slug === post.value.slug))
const previousArticle = computed(() => currentIndex.value > 0 ? articles.value[currentIndex.value - 1] : null)
const nextArticle = computed(() => currentIndex.value >= 0 && currentIndex.value < articles.value.length - 1 ? articles.value[currentIndex.value + 1] : null)

// Product updates are the collection's Announcements category: the newest one is linked from every other
// article, and an older one says it has been superseded. Resolved from the articles already read, so a new
// announcement moves every link without editing a post.
const UPDATES_CATEGORY_SLUG = 'announcements'
const isUpdate = computed(() => post.value.category?.slug === UPDATES_CATEGORY_SLUG)
const latestUpdate = computed(() => articles.value.filter(item => item.category?.slug === UPDATES_CATEGORY_SLUG)
  .reduce<typeof articles.value[number] | null>((newest, item) => !newest || (item.published_at ?? '') > (newest.published_at ?? '') ? item : newest, null))
const earlierUpdate = computed(() => isUpdate.value && latestUpdate.value !== null && latestUpdate.value.id !== post.value.id)

// Related: the article's own category first, then the rest of the collection, newest first, never the article itself.
const relatedHeadingId = 'related-articles-heading'
const relatedArticles = computed(() => {
  const newestFirst = (list: typeof articles.value) => [...list].sort((left, right) => (right.published_at ?? '').localeCompare(left.published_at ?? ''))
  const others = articles.value.filter(item => item.id !== post.value.id)
  const categoryId = post.value.category?.id
  const own = categoryId ? newestFirst(others.filter(item => item.category?.id === categoryId)) : []
  return [...own, ...newestFirst(others.filter(item => !own.includes(item)))].slice(0, 3)
})

// The h2 and h3 headings, with the ids the body renders them with: read from the blocks, not by rendering the article a second time.
const tocHeadings = computed<MarkdownHeading[]>(() => post.value.content_blocks.flatMap((block, index): MarkdownHeading[] => {
  if (block.type === 'markdown') return markdownHeadings(String(block.data.markdown || ''), index)
  if (block.type !== 'heading') return []
  const level = Math.max(2, Math.min(6, block.level || 2))
  const text = String(block.data.text || '')
  return level === 2 || level === 3 ? [{ id: `${headingAnchor(text)}-${index}`, text: decodeHtmlEntities(text.replace(/<[^>]+>/g, '')), depth: level }] : []
}))
// The column is there only when the article has headings to list; an empty one left a blank strip beside the text.
const hasToc = computed(() => tocHeadings.value.length > 0)
const articleBodyRef = shallowRef<Element | null>(null)
useCopyableCodeBlocks(articleBodyRef, computed(() => post.value.content_blocks))

useSocialMetadata(() => {
  return {
    pageType: 'article',
    title: post.value.title,
    description: post.value.excerpt,
    path: articlePath.value,
    author: authorName.value,
    publishedAt: post.value.published_at,
    discoverability: post.value.visibility,
    socialImage: post.value.social_image,
    breadcrumbs: breadcrumbs.value,
    contentBlocks: post.value.content_blocks,
    article: {
      type: props.collection === 'docs' ? 'TechArticle' : 'BlogPosting',
      imageUrl: resolveSocialImageUrl(post.value.cover ?? null),
      imageWidth: post.value.cover?.width,
      imageHeight: post.value.cover?.height,
      dateModified: post.value.updated_at,
      articleSection: post.value.category?.name,
      inLanguage: locale.value === 'en' ? 'en-US' : locale.value,
    },
  }
})
</script>

<style scoped>
[data-collection="docs"] :deep(.blog-article-header h1) { font-size: clamp(1.875rem, 4vw, 2.75rem); overflow-wrap: anywhere; }
[data-collection="docs"] :deep(.blog-article-header > p) { font-size: 1.125rem; line-height: 1.75; }
[data-collection="docs"] :deep(.blog-article figure img) { height: auto; object-fit: contain; }
</style>
