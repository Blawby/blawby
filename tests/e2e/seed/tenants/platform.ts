import { readFileSync } from 'node:fs'
import type { SeedClient } from '../client.ts'
import { editPage } from './common.ts'

export async function seedPlatform(owner: SeedClient, platformOrganizationId: string) {
  const tool = <T>(name: string, args: Record<string, unknown>) => owner.tool<T>(platformOrganizationId, name, args)

  const { pages } = await tool<{ pages: Array<{ id: string; path: string }> }>('list_site_pages', { locale: 'en' })
  const terms = pages.find(page => page.path === '/policies/terms')
  if (!terms) throw new Error('The platform site has no Terms of Service page')
  await editPage(tool, terms.id, blocks => [...blocks, {
    type: 'markdown', data: { markdown: readFileSync(new URL('../../../../docs/operations/2729/payment-terms.md', import.meta.url), 'utf8'), editor_mode: 'source' },
  }])
  const home = pages.find(page => page.path === '/')
  if (!home) throw new Error('The platform site has no home page')
  const { page } = await editPage(tool, home.id, (blocks) => {
    if (!blocks.some(block => block.type === 'hero')) throw new Error('The platform home page has no hero')
    return blocks.map(block => block.type === 'hero'
      ? { ...block, data: { title: 'Your business, online in minutes', subtitle: 'Websites, bookings and messages for local businesses.', cta_label: 'Start free', cta_url: '/signup' } }
      : block)
  })
  const hero = page.blocks.find(block => block.type === 'hero')!

  for (const [locale, title, heading] of [
    ['de', 'Blawby Deutsch', 'Ihre Website in wenigen Minuten'],
    ['ja', 'Blawby 日本語', 'ウェブサイトを数分で公開'],
    ['zh-Hans', 'Blawby 简体中文', '几分钟内发布网站'],
    ['zh-Hant', 'Blawby 繁體中文', '幾分鐘內發佈網站'],
  ]) {
    await tool('add_organization_language', { locale })
    await tool('create_site_page', {
      page_id: home.id, path: '/', locale, title,
      blocks: [{
        type: 'hero',
        source_block_id: hero.id,
        data: { title: heading },
      }],
    })
    await tool('update_organization_language', { locale, status: 'published' })
  }

  const { category } = await tool<{ category: { id: string } }>('create_article_category', { collection: 'docs', name: 'MCP tools' })
  const { post: reference } = await tool<{ post: { id: string; updated_at: string } }>('create_blog_post', {
    idempotency_key: 'platform-mcp-reference',
    collection: 'docs', category_id: category.id, slug: 'mcp-tool-reference', title: 'MCP tool reference',
    blocks: [{ type: 'markdown', data: { markdown: '<!-- blawby:mcp-tool-reference -->', editor_mode: 'source' } }],
  })
  await tool('update_blog_post', { post_id: reference.id, updated_at: reference.updated_at, status: 'published' })

  for (const [path, title] of [['/plugin', 'Blawby for your AI assistant'], ['/products', 'Your website is just the beginning']]) {
    await tool('create_site_page', { path, title, page_type: 'custom', recipe: 'products', locale: 'en', blocks: [{ type: 'hero', data: { title } }] })
  }
  await tool('create_site_page', {
    path: '/pricing', title: 'Pricing', page_type: 'custom', locale: 'en',
    blocks: [
      { type: 'hero', data: { eyebrow: 'Simple, flexible plans', title: 'Simple, transparent pricing.' } },
      { type: 'feature_grid', data: { source: 'billing_plans', title: 'Plans' } },
      { type: 'feature_grid', data: { source: 'billing_features', title: 'Compare the details.' } },
    ],
  })
}
