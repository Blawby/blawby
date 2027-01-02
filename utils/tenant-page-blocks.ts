import { marked } from 'marked'
import { decodeHtmlEntities } from './markdown'
import { isSiteLink } from '../shared/site-link'
import { memoize } from '../shared/memoize'
import { platformText } from '~/shared/platform-locales'
import { hasPublicLocationPages } from '~/utils/site-routing'
import { parsePricingAmount, pricingCalculatorConfig, pricingCalculatorRows } from '~/utils/pricing-calculator'
import { FAQ_BLOCK_SOURCES } from '../shared/faq-block'
import { videoDuration, videoUploadDate, youTubeVideoId } from '../shared/youtube-video'
import { PLATFORM_LOCALES } from '../shared/platform-locales'

export const TENANT_PAGE_SCHEMA_VERSION = 1 as const

export type TenantPageBlockType =
  | 'heading'
  | 'markdown'
  | 'image'
  | 'gallery'
  | 'video'
  | 'faq'
  | 'how_to'
  | 'divider'
  | 'cta'
  | 'callout'
  | 'hero'
  | 'button_group'
  | 'feature_grid'
  | 'team_grid'
  | 'testimonial_grid'
  | 'contact_cta'
  | 'booking_cta'
  | 'donation_choices'
  | 'page_grid'
  | 'product_grid'
  | 'location_grid'
  | 'ai_assistance'
  | 'transcript'
  | 'comparison'
  | 'stat_grid'
  | 'workflow_grid'
  | 'showcase'
  | 'language_reach'
  | 'steps'
  | 'video_feature'
  | 'media_text'
  | 'contact_form'
  | 'subscribe'
  | 'social_posts'

export type TenantPageType = 'custom' | 'recipe' | 'legal' | 'system'

export interface TenantPageBlock {
  source_block_id?: string | null
  parent_block_id?: string | null
  level?: number | null
  id: string
  type: TenantPageBlockType
  position: number
  data: Record<string, unknown>
  media: TenantPageMedia[]
}

export interface TenantPageHowToStep {
  name: string
  text?: string | null
}

export interface TenantPageHowToData extends Record<string, unknown> {
  title?: string | null
  description?: string | null
  estimated_time?: string | null
  tool_items?: string[]
  supply_items?: string[]
  steps: TenantPageHowToStep[]
}

export interface TenantPageMedia {
  asset_id: string
  slot: string
  sort_order?: number
  public_url?: string | null
  thumbnail_url?: string | null
  kind?: string | null
  alt_text?: string | null
  // What names the asset when it has no alt text — the same label the media
  // endpoint would have supplied, so a picker reading this summary shows what it
  // would have shown after fetching.
  file_name?: string | null
  width?: number | null
  height?: number | null
}

export interface TenantPageSnapshotMetadata {
  locale: string
  path: string
  title: string
  summary: string | null
  pageType: TenantPageType
  recipe: string | null
}

/**
 * One field a block stores, described well enough that every surface can be
 * derived from it rather than repeating it.
 *
 * `fields` used to be a list of bare names that nothing read, while the editor's
 * controls, the writer's allow-list, the MCP description and the translatable
 * paths were four more hand-written lists of the same thing. They disagreed:
 * donation tiers were declared at a key nothing writes, so a tier's words could
 * never be translated, and a feature row's Value and Icon were invisible to
 * localization for the same reason. Describing a field once fixes all of them at
 * once, and makes the disagreement unrepresentable.
 */
export interface TenantPageField {
  kind: 'text' | 'markdown' | 'url' | 'enum' | 'media' | 'reference' | 'list' | 'calculator' | 'number' | 'record'
  label: string
  /** What an author or assistant needs to know to fill it, beyond its label. */
  description?: string
  required?: boolean
  /** Long-form prose; a single-line control is wrong for it. */
  multiline?: boolean
  /** Text is translated unless it is a machine value — a url, an icon, an enum. */
  translatable?: boolean
  options?: readonly { value: string; label: string; platformOnly?: boolean }[]
  /** A list's item shape, or a record's fields. Absent means a list of plain strings. */
  of?: Readonly<Record<string, TenantPageField>>
  /** A number's lower bound, or a required list's minimum item count. */
  min?: number
  /** A number's upper bound. */
  max?: number
  /** Which canonical record a reference selects. */
  reference?: 'page' | 'product' | 'collection' | 'location'
  /** The media placement slot this field's asset occupies. */
  slot?: string
  /** A record every block shares, which a tool schema names once (shared/content-registries.ts). */
  definition?: 'background'
  /** What the picker offers for a media field. Images unless the field says otherwise. */
  accept?: 'image' | 'video' | 'any'
  /**
   * `level` writes the block's own column, not its data. The heading level
   * control wrote `data.level`, which the writer deletes and no renderer reads,
   * so choosing a level did nothing at all.
   */
  store?: 'data' | 'level'
  /** Which editor leaf shows this field. */
  section?: string
  /** A field that is meaningless without its partner — a label with no url. */
  pairedWith?: string
  /** Shown only when another field holds one of these values. */
  availableWhen?: { field: string; equals: readonly string[] }
  default?: string
  /** Drawn only by Blawby's own pages: a business's site does not show it, so its editor does not offer it. */
  platformOnly?: true
  productsHeroOnly?: true
}

export interface TenantPageFieldContext {
  platform: boolean
  path: string | null
  recipe: string | null
}

export function isPlatformProductsHero(page: Pick<TenantPageFieldContext, 'path' | 'recipe'>) {
  return page.recipe === 'products' && page.path !== null && page.path !== '/plugin'
}

export function tenantPageFieldAvailable(field: TenantPageField, page?: TenantPageFieldContext) {
  if (field.productsHeroOnly) return !!page?.platform && isPlatformProductsHero(page)
  return !field.platformOnly || !!page?.platform
}

export interface TenantPageBlockDefinition {
  type: TenantPageBlockType
  label: string
  /** The section type pictogram in the CMS list and picker. */
  icon: string
  description: string
  schemaVersion: typeof TENANT_PAGE_SCHEMA_VERSION
  allowedRecipes: readonly string[]
  allowedPageTypes: readonly TenantPageType[]
  fields: Readonly<Record<string, TenantPageField>>
  accessibility: 'required' | 'inherited'
  seo: 'structured' | 'inherited' | 'none'
}

export const SOCIAL_POSTS_BLOCK_MAX = 12
export const transcriptDefaultLabel = memoize((locale: string = 'en') => (platformText(locale, 'cms_metadata.registry.read_the_transcript_bc649e')), { getKey: (locale: string = 'en') => locale })

/** A transcript's control label: the author's, or the default. */
export function transcriptLabel(data: Record<string, unknown>, locale = 'en'): string {
  return typeof data.label === 'string' && data.label.trim() ? data.label.trim() : transcriptDefaultLabel(locale)
}

/** A transcript as search and LLM text: its label as a heading, then the transcript. */
export function transcriptMarkdown(data: Record<string, unknown>): string {
  const markdown = typeof data.markdown === 'string' ? data.markdown.trim() : ''
  return markdown ? `## ${transcriptLabel(data)}\n\n${markdown}` : ''
}
export const SOCIAL_POSTS_BLOCK_DEFAULT = 6

const ALL_RECIPES = [
  'custom', 'about', 'pricing', 'donate', 'legal', 'contact', 'schedule', 'home',
  'services', 'privacy', 'terms', 'third-party-notices', 'locations', 'menu', 'order',
  'products', 'reservations', 'qa', 'reviews', 'posts', 'photos', 'blog',
] as const

export const TENANT_PAGE_RECIPE_REGISTRY = new Set<string>(ALL_RECIPES)
export const TENANT_PAGE_TYPES: readonly TenantPageType[] = ['custom', 'recipe', 'legal', 'system']

const text = (label: string, extra: Partial<TenantPageField> = {}): TenantPageField => ({ kind: 'text', label, section: 'copy', ...extra })
const prose = (label: string, extra: Partial<TenantPageField> = {}): TenantPageField => ({ kind: 'text', label, multiline: true, section: 'copy', ...extra })
const link = (label: string, extra: Partial<TenantPageField> = {}): TenantPageField => ({ kind: 'url', label, translatable: false, section: 'button', ...extra })

function starsField(locale: string): TenantPageField {
  return {
    kind: 'enum', label: platformText(locale, 'cms_metadata.registry.stars_above_the_headline_7b1e79'), translatable: false, section: 'headline', default: 'hidden', options: [
      { value: 'hidden', label: platformText(locale, 'cms_metadata.registry.hidden_7e6fef') }, { value: 'visible', label: platformText(locale, 'cms_metadata.registry.visible_8411f5') },
    ],
  }
}

// Product captures retain their original file; the page owns the visible crop.
const productImageFields = memoize((locale: string = 'en') => ({
  image_ratio: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.image_proportions_966b48'), translatable: false, section: 'image_display', platformOnly: true, options: [
    { value: 'original', label: platformText(locale, 'cms_metadata.registry.original_88d759') }, { value: 'portrait', label: platformText(locale, 'cms_metadata.registry.portrait_4_5_66a1d9') },
    { value: 'square', label: platformText(locale, 'cms.square') }, { value: 'landscape', label: platformText(locale, 'cms_metadata.registry.landscape_6_5_a185ea') },
  ] },
  image_position: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.image_focus_8fc981'), translatable: false, section: 'image_display', platformOnly: true, options: [
    { value: 'top', label: platformText(locale, 'cms_metadata.registry.top_d5cdfc') }, { value: 'center', label: platformText(locale, 'cms_metadata.registry.centre_45c193') }, { value: 'bottom', label: platformText(locale, 'cms_metadata.registry.bottom_479ad2') },
  ] },
} as const), { getKey: (locale: string = 'en') => locale })

// A section's band: the site's palette as the visitor's color mode picks it, or
// always its light or always its dark colors, so a page can alternate bands.
const toneField = memoize((locale: string = 'en') => ({
  tone: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.band_0bd9ce'), translatable: false, section: 'settings', default: 'site', options: [
    { value: 'site', label: platformText(locale, 'cms_metadata.registry.follow_the_site_9f0375') }, { value: 'light', label: platformText(locale, 'cms_metadata.account.theme_light') }, { value: 'dark', label: platformText(locale, 'cms_metadata.account.theme_dark') },
  ] },
} as const), { getKey: (locale: string = 'en') => locale })

// How a YouTube video plays: the standard player, or muted, looping and
// without controls, the way a background clip plays.
const videoPlaybackField = (section: string, locale = 'en'): TenantPageField => ({
  kind: 'enum', label: platformText(locale, 'cms_metadata.registry.playback_2db1db'), translatable: false, section, default: 'player', options: [
    { value: 'player', label: platformText(locale, 'cms_metadata.registry.player_64aee8') }, { value: 'background', label: platformText(locale, 'cms_metadata.registry.muted_loop_626712') },
  ],
})

/** A call to action is one prompt and one button, and the button needs both halves. */
const ctaFields = memoize((locale: string = 'en') => ({
  layout: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', options: [
    { value: 'centered', label: platformText(locale, 'cms_metadata.registry.centred_4d244e') }, { value: 'compact', label: platformText(locale, 'cms_metadata.registry.compact_994526'), platformOnly: true },
  ] },
  title: text(platformText(locale, 'cms.title')),
  accent: text(platformText(locale, 'cms_metadata.registry.emphasised_phrase_32e30b')),
  description: prose(platformText(locale, 'cms.description')),
  label: text(platformText(locale, 'cms.button_label'), { section: 'button', pairedWith: 'url' }),
  url: link(platformText(locale, 'cms.button_url'), { pairedWith: 'label' }),
  // A second button, which four platform prompts already carry and no list
  // declared, so it could be written and never translated or validated.
  secondary_label: text(platformText(locale, 'cms_metadata.registry.second_button_label_5c348a'), { section: 'second_button', pairedWith: 'secondary_url' }),
  secondary_url: link(platformText(locale, 'cms_metadata.registry.second_button_url_5ca659'), { section: 'second_button', pairedWith: 'secondary_label' }),
  // The prompt's picture behind its words.
  media: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.background_image_f52a68'), translatable: false, section: 'image', slot: 'media' },
  // Pictures beside the words: one is shown whole, as a cut-out; several are set
  // beside and below the words as a collage.
  gallery: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.pictures_beside_the_words_28d721'), translatable: false, section: 'image', slot: 'gallery' },
  ...toneField(locale),
} as const), { getKey: (locale: string = 'en') => locale })

// What lets a page describe its video to search engines.
const videoUploadDateField = (section: string, locale = 'en'): TenantPageField => ({
  kind: 'text', label: platformText(locale, 'cms.authoring_upload_date'), translatable: false, section,
  description: platformText(locale, 'cms_metadata.registry.required_for_the_video_to_appear_in_search_structured_data_yyyy_mm_3aa39e'),
})
const videoDurationField = (section: string, locale = 'en'): TenantPageField => ({
  kind: 'text', label: platformText(locale, 'cms.video_length'), translatable: false, section,
  description: platformText(locale, 'cms_metadata.registry.the_video_s_length_h_mm_ss_mm_ss_or_iso_8601_505bc7'),
})

const gridItemFields = memoize((locale: string = 'en') => ({
  title: text(platformText(locale, 'cms.title'), { required: true }),
  description: prose(platformText(locale, 'cms.description')),
  // A card whose words are a list of links — a firm's contact methods — needs
  // rich text, not a paragraph. It was stored as `cardsContent` on a block
  // calling itself a contact CTA, which is why one page held two of those and
  // nothing could tell them apart.
  body: { kind: 'markdown', label: platformText(locale, 'cms_metadata.registry.rich_text_650545'), section: 'copy' } as TenantPageField,
  // Declared because the item editor writes them. They were in no field list,
  // so a feature row's headline number and icon could never be translated or
  // validated.
  value: text(platformText(locale, 'cms.value')),
  icon: text(platformText(locale, 'cms.icon'), { translatable: false, section: 'icon' }),
  media: { kind: 'media', label: platformText(locale, 'cms.image'), translatable: false, section: 'image', slot: 'image' } as TenantPageField,
  label: text(platformText(locale, 'cms.link_label'), { section: 'link', pairedWith: 'url' }),
  url: link(platformText(locale, 'cms.link_url'), { section: 'link', pairedWith: 'label' }),
} as const), { getKey: (locale: string = 'en') => locale })

export const BACKGROUND_POSITIONS = ['center', 'top', 'top_right', 'right', 'bottom_right', 'bottom', 'bottom_left', 'left', 'top_left'] as const
export type BackgroundPosition = typeof BACKGROUND_POSITIONS[number]
export const BACKGROUND_SIZES = ['cover', 'full_width', 'third'] as const
export type BackgroundSize = typeof BACKGROUND_SIZES[number]

/**
 * A picture behind a block, and where it sits: filling the block, across its
 * width, or a third of its width in a corner, at an opacity. Every block takes
 * one except those whose own `media` is already the picture behind or beside
 * their words (a hero, a call to action, an image).
 */
const backgroundFields = memoize((locale: string = 'en') => ({
  background_image: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.background_image_f52a68'), translatable: false, section: 'background', slot: 'background' },
  background: { kind: 'record', label: platformText(locale, 'cms_metadata.registry.background_ea2b8a'), translatable: false, section: 'background', definition: 'background', of: {
    position: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.position_6d031a'), translatable: false, default: 'center', options: [
      { value: 'center', label: platformText(locale, 'cms_metadata.registry.centre_45c193') },
      { value: 'top', label: platformText(locale, 'cms_metadata.registry.top_d5cdfc') },
      { value: 'top_right', label: platformText(locale, 'cms_metadata.registry.top_right_d83cbe') },
      { value: 'right', label: platformText(locale, 'cms_metadata.registry.right_883361') },
      { value: 'bottom_right', label: platformText(locale, 'cms_metadata.registry.bottom_right_b4b7cb') },
      { value: 'bottom', label: platformText(locale, 'cms_metadata.registry.bottom_479ad2') },
      { value: 'bottom_left', label: platformText(locale, 'cms_metadata.registry.bottom_left_f5a57b') },
      { value: 'left', label: platformText(locale, 'cms_metadata.registry.left_58eb90') },
      { value: 'top_left', label: platformText(locale, 'cms_metadata.registry.top_left_a0eda5') },
    ] },
    size: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.size_1af851'), translatable: false, default: 'cover', options: [
      { value: 'cover', label: platformText(locale, 'cms_metadata.registry.fill_the_block_1087ca') },
      { value: 'full_width', label: platformText(locale, 'cms_metadata.registry.full_width_d34008') },
      { value: 'third', label: platformText(locale, 'cms_metadata.registry.a_third_of_the_width_ed1e72') },
    ] },
    opacity: { kind: 'number', label: platformText(locale, 'cms_metadata.registry.opacity_60fdcc'), translatable: false, min: 0, max: 100, default: '100' },
  } },
} satisfies Record<string, TenantPageField>), { getKey: (locale: string = 'en') => locale })

// The sections that draw a background picture: their own band takes it, or the page draws it behind them.
// A section that paints an opaque band of its own declares no background, as a Shopify section declares only the settings it draws.
export const BACKGROUND_BLOCK_TYPES = ['faq', 'page_grid', 'feature_grid', 'stat_grid', 'contact_form', 'social_posts'] as const satisfies readonly TenantPageBlockType[]

function withBackgrounds(locale: string, registry: Record<TenantPageBlockType, TenantPageBlockDefinition>): Record<TenantPageBlockType, TenantPageBlockDefinition> {
  for (const type of BACKGROUND_BLOCK_TYPES) registry[type].fields = { ...registry[type].fields, ...backgroundFields(locale) }
  return registry
}

export const tenantPageBlockRegistry = memoize((locale: string = 'en'): Record<TenantPageBlockType, TenantPageBlockDefinition> => withBackgrounds(locale, {
  heading: blockDefinitionWithMetadata('heading', platformText(locale, 'cms_metadata.registry.heading_b34f17'), 'i-lucide-heading', platformText(locale, 'cms_metadata.registry.a_heading_a_visitor_reads_29ccea'), ALL_RECIPES, {
    text: text(platformText(locale, 'cms_metadata.registry.heading_text_9301c4'), { required: true, section: 'content' }),
    // Writes the block's own column. See TenantPageField.store.
    level: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.level_170930'), translatable: false, section: 'content', store: 'level', default: '2',
      options: [1, 2, 3, 4, 5, 6].map(n => ({ value: String(n), label: platformText(locale, 'cms_metadata.registry.h_value_1_fa8e8f', { value_1: n }) })),
    },
  }, { accessibility: 'required', seo: 'structured' }),

  markdown: blockDefinitionWithMetadata('markdown', platformText(locale, 'cms_metadata.registry.text_71988c'), 'i-lucide-text', platformText(locale, 'cms_metadata.registry.paragraphs_lists_and_links_4dbffc'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms.title')),
    markdown: { kind: 'markdown', label: platformText(locale, 'cms_metadata.registry.text_71988c'), required: true, section: 'content' },
    // Left out, the writer takes it from the text: source for tables or raw HTML, otherwise rich.
    editor_mode: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.editor_936a16'), translatable: false, section: 'content', default: 'rich',
      options: [{ value: 'rich', label: platformText(locale, 'cms_metadata.registry.rich_text_650545') }, { value: 'source', label: platformText(locale, 'cms_metadata.registry.markdown_source_580118') }],
    },
  }, { accessibility: 'required', seo: 'inherited' }),

  image: blockDefinitionWithMetadata('image', platformText(locale, 'cms.image'), 'i-lucide-image', platformText(locale, 'cms_metadata.registry.one_picture_1dcc2c'), ALL_RECIPES, {
    media: { kind: 'media', label: platformText(locale, 'cms.image'), translatable: false, section: 'content', slot: 'media' },
    caption: prose(platformText(locale, 'cms.caption'), { section: 'content' }),
  }),

  gallery: blockDefinitionWithMetadata('gallery', platformText(locale, 'cms.gallery'), 'i-lucide-images', platformText(locale, 'cms_metadata.registry.pictures_in_an_order_you_choose_6f5da1'), ALL_RECIPES, {
    media: { kind: 'media', label: platformText(locale, 'cms.images'), translatable: false, section: 'content', slot: 'gallery' },
    caption: text(platformText(locale, 'cms.caption'), { section: 'content' }),
  }),

  // A YouTube video, embedded. Its url may be any address YouTube gives out;
  // the upload date is what lets the page describe it to search engines.
  video: blockDefinitionWithMetadata('video', platformText(locale, 'cms_metadata.registry.video_d534be'), 'i-lucide-video', platformText(locale, 'cms_metadata.registry.a_youtube_video_bfd36c'), ALL_RECIPES, {
    url: link(platformText(locale, 'cms.authoring_youtube_link'), { required: true, section: 'content' }),
    title: text(platformText(locale, 'cms_metadata.registry.video_title_ff9a99'), { required: true, section: 'content' }),
    caption: text(platformText(locale, 'cms.caption'), { section: 'content' }),
    playback: videoPlaybackField('content', locale),
    ...toneField(locale),
    upload_date: videoUploadDateField('search', locale),
    duration: videoDurationField('search', locale),
  }, { accessibility: 'required', seo: 'structured' }),

  faq: blockDefinitionWithMetadata('faq', platformText(locale, 'cms_metadata.registry.questions_answers_170c55'), 'i-lucide-messages-square', platformText(locale, 'cms_metadata.registry.the_questions_published_for_this_page_or_site_b2f0fb'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms.title'), { section: 'settings' }),
    source: {
      kind: 'enum', label: platformText(locale, 'cms.questions'), required: true, translatable: false, section: 'settings', default: 'page_qa',
      options: [{ value: 'page_qa', label: platformText(locale, 'cms_metadata.registry.this_page_s_questions_cd2308') }, { value: 'organization_qa', label: platformText(locale, 'cms_metadata.registry.the_site_s_questions_77a36b') }],
    },
    // Rows open one answer at a time; cards show every answer at once, in three columns.
    layout: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', default: 'rows',
      options: [{ value: 'rows', label: platformText(locale, 'cms_metadata.registry.rows_101f2f') }, { value: 'cards', label: platformText(locale, 'cms_metadata.registry.cards_a52fcb') }],
    },
    items: {
      kind: 'list',
      label: platformText(locale, 'cms.questions'),
      section: 'items',
      of: {
        title: text(platformText(locale, 'cms.question'), { required: true }),
        description: prose(platformText(locale, 'cms.answer')),
      },
      availableWhen: { field: 'source', equals: ['page_qa'] },
    },
  }, { accessibility: 'required', seo: 'structured' }),

  how_to: blockDefinitionWithMetadata('how_to', platformText(locale, 'cms_metadata.registry.how_to_e6cd81'), 'i-lucide-list-ordered', platformText(locale, 'cms_metadata.registry.steps_in_order_1a2679'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms.title'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms_metadata.registry.introduction_b60535'), { section: 'copy' }),
    label: text(platformText(locale, 'cms.label'), { section: 'settings' }),
    estimated_time: text(platformText(locale, 'cms_metadata.registry.estimated_time_163e70'), { section: 'settings' }),
    // Their own leaf: settings held five controls, and DESIGN.md's answer to a
    // form that grows is another level, never a tighter one.
    tool_items: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.tools_ea93d6'), section: 'materials' },
    supply_items: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.supplies_6be756'), section: 'materials' },
    steps: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.steps_1de3df'), required: true, min: 1, section: 'steps',
      of: { name: text(platformText(locale, 'cms.name'), { required: true }), text: prose(platformText(locale, 'cms_metadata.registry.text_71988c')) },
    },
  }, { accessibility: 'required', seo: 'structured' }),

  // After a hero, a divider closes the hero section with the shield; elsewhere it is a plain break.
  divider: blockDefinitionWithMetadata('divider', platformText(locale, 'cms.divider'), 'i-lucide-minus', platformText(locale, 'cms_metadata.registry.a_break_between_sections_efaedd'), ALL_RECIPES, {},
    { accessibility: 'inherited', seo: 'none' }),

  cta: blockDefinitionWithMetadata('cta', platformText(locale, 'cms_metadata.registry.call_to_action_c48cd2'), 'i-lucide-mouse-pointer-click', platformText(locale, 'cms_metadata.registry.a_prompt_with_one_button_55ec2e'), ALL_RECIPES, {
    ...ctaFields(locale),
    status: { kind: 'enum', label: platformText(locale, 'cms.visibility'), translatable: false, options: [{ value: 'active', label: platformText(locale, 'cms_metadata.registry.visible_8411f5') }, { value: 'hidden', label: platformText(locale, 'cms_metadata.registry.hidden_7e6fef') }] },
  }),
  contact_cta: blockDefinitionWithMetadata('contact_cta', platformText(locale, 'cms_metadata.registry.contact_prompt_76d456'), 'i-lucide-phone', platformText(locale, 'cms_metadata.registry.a_prompt_to_get_in_touch_82dbde'), ALL_RECIPES, ctaFields(locale)),
  // A booking prompt says what it costs and what the visitor is agreeing to.
  // Both were stored and read as `priceLine` and `notice`, which no list
  // declared, so neither could be translated — and the button was a second
  // naming of the one every other prompt uses.
  booking_cta: blockDefinitionWithMetadata('booking_cta', platformText(locale, 'cms_metadata.registry.booking_prompt_64b5d7'), 'i-lucide-calendar-check', platformText(locale, 'cms_metadata.registry.a_prompt_to_book_83594b'), ALL_RECIPES, {
    ...ctaFields(locale),
    price_line: text(platformText(locale, 'cms_metadata.registry.price_line_f15c7b'), { section: 'settings' }),
    notice: prose(platformText(locale, 'cms_metadata.registry.small_print_494518'), { section: 'settings' }),
  }),

  callout: blockDefinitionWithMetadata('callout', platformText(locale, 'cms_metadata.registry.callout_14bfdc'), 'i-lucide-message-square-text', platformText(locale, 'cms_metadata.registry.a_highlighted_message_1d9dae'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms.title')),
    body: prose(platformText(locale, 'cms.message')),
    items: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.supporting_facts_55efc0'), section: 'items', of: gridItemFields(locale) },
    tone: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.tone_c2c8b7'), translatable: false, section: 'copy', default: 'neutral',
      options: ['neutral', 'info', 'success', 'warning', 'danger'].map(value => ({ value, label: value.replace(/^\w/, c => c.toUpperCase()) })),
    },
    // The word on the panel a callout draws beside its message — "Example",
    // "Saya Theme". Five platform callouts already carried it and no list
    // declared it, so it could be written and never translated.
    badge: text(platformText(locale, 'cms_metadata.registry.badge_002474'), { section: 'settings' }),
    buttons: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.buttons_d45258'), section: 'buttons', of: { label: text(platformText(locale, 'cms.label'), { required: true }), url: link(platformText(locale, 'cms.url')) } },
  }),

  hero: blockDefinitionWithMetadata('hero', platformText(locale, 'cms_metadata.registry.hero_72a934'), 'i-lucide-panels-top-left', platformText(locale, 'cms_metadata.registry.the_opening_of_a_page_4f5b96'), ALL_RECIPES, {
    // The headline and the phrase inside it that carries emphasis; the rest of
    // the opening words are their own concern, because four controls is not a
    // leaf (DESIGN.md).
    title: text(platformText(locale, 'cms.headline'), { required: true, section: 'headline' }),
    accent: text(platformText(locale, 'cms_metadata.registry.emphasised_phrase_32e30b'), { section: 'headline' }),
    // Phrases that take turns as the headline's closing line, one at a time.
    rotating_accents: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.rotating_closing_phrases_4e1c67'), section: 'headline', platformOnly: true },
    eyebrow: text(platformText(locale, 'cms_metadata.registry.eyebrow_d821dd')),
    subtitle: prose(platformText(locale, 'cms_metadata.registry.subheading_f593a1')),
    stars: starsField(locale),
    align: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.text_alignment_9a5e5a'), translatable: false, section: 'settings', default: 'left', options: [
      { value: 'left', label: platformText(locale, 'cms_metadata.registry.left_58eb90') }, { value: 'center', label: platformText(locale, 'cms_metadata.registry.centred_4d244e') },
    ] },
    media: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.image_or_video_29df49'), translatable: false, section: 'image', slot: 'media', accept: 'any' },
    gallery: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.product_image_1d9518'), translatable: false, section: 'image', slot: 'gallery', productsHeroOnly: true },
    cta_label: text(platformText(locale, 'cms.button_label'), { section: 'button', pairedWith: 'cta_url' }),
    cta_url: link(platformText(locale, 'cms.button_url'), { pairedWith: 'cta_label' }),
    // A second button, which eight platform heroes already carry and no list
    // declared, so it could be written and never translated or validated.
    secondary_label: text(platformText(locale, 'cms_metadata.registry.second_button_label_5c348a'), { section: 'second_button', pairedWith: 'secondary_url' }),
    secondary_url: link(platformText(locale, 'cms_metadata.registry.second_button_url_5ca659'), { section: 'second_button', pairedWith: 'secondary_label' }),
  }, { accessibility: 'required', seo: 'structured' }),

  button_group: blockDefinitionWithMetadata('button_group', platformText(locale, 'cms_metadata.registry.buttons_d45258'), 'i-lucide-mouse-pointer-click', platformText(locale, 'cms_metadata.registry.a_row_of_links_101330'), ALL_RECIPES, {
    layout: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', options: [
      { value: 'buttons', label: platformText(locale, 'cms_metadata.registry.buttons_d45258') }, { value: 'links', label: platformText(locale, 'cms_metadata.registry.open_links_ae59cb'), platformOnly: true },
    ] },
    buttons: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.buttons_d45258'), section: 'buttons', of: { label: text(platformText(locale, 'cms.label'), { required: true }), url: link(platformText(locale, 'cms.url')) } },
  }),

  feature_grid: blockDefinitionWithMetadata('feature_grid', platformText(locale, 'cms_metadata.registry.features_5697d0'), 'i-lucide-layout-grid', platformText(locale, 'cms_metadata.registry.a_grid_you_write_or_rows_read_from_your_site_2ef22b'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'headline' }),
    title_muted: text(platformText(locale, 'cms_metadata.registry.closing_title_7242a3'), { section: 'headline' }),
    eyebrow: text(platformText(locale, 'cms_metadata.registry.eyebrow_d821dd'), { section: 'copy' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'copy' }),
    source: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.rows_101f2f'), translatable: false, section: 'settings', default: 'manual',
      options: [
        { value: 'manual', label: platformText(locale, 'cms_metadata.registry.items_i_write_69a812') },
        { value: 'organization_posts', label: platformText(locale, 'cms_metadata.registry.published_articles_cdca2e') },
        { value: 'calculator', label: platformText(locale, 'cms_metadata.registry.pricing_calculator_ba8acc') },
        { value: 'billing_plans', label: platformText(locale, 'cms_metadata.registry.blawby_plans_6fea1e'), platformOnly: true },
        { value: 'billing_features', label: platformText(locale, 'cms_metadata.registry.blawby_plan_capabilities_8c8816'), platformOnly: true },
      ],
    },
    items: { kind: 'list', label: platformText(locale, 'cms.items'), section: 'items', of: gridItemFields(locale), availableWhen: { field: 'source', equals: ['manual'] } },
    limit: { kind: 'number', label: platformText(locale, 'cms_metadata.registry.article_count_f6022a'), translatable: false, section: 'settings', min: 1, availableWhen: { field: 'source', equals: ['organization_posts'] } },
    // How Blawby's own pages draw written items: as icon cards, or as
    // pictures with their words beneath.
    layout: {
      kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', default: 'cards',
      availableWhen: { field: 'source', equals: ['manual'] },
      options: [
        { value: 'cards', label: platformText(locale, 'cms_metadata.registry.cards_a52fcb') },
        { value: 'pictures', label: platformText(locale, 'cms_metadata.registry.pictures_1e6245') },
        { value: 'columns', label: platformText(locale, 'cms_metadata.registry.open_columns_160413') },
        { value: 'strip', label: platformText(locale, 'cms_metadata.registry.logos_2b0709') },
        { value: 'list', label: platformText(locale, 'cms.list') },
      ],
    },
    ...toneField(locale),
    calculator: { kind: 'calculator', label: platformText(locale, 'cms_metadata.registry.calculator_668b80'), translatable: false, section: 'calculator', availableWhen: { field: 'source', equals: ['calculator'] } },
    // The one button a practice area's feature list carries over its picture.
    // Declared here so the firm writes its words and its destination, the way
    // every other button on a page is written, rather than a template holding
    // an English label and a route no one can change.
    cta_label: text(platformText(locale, 'cms.button_label'), { section: 'button', pairedWith: 'cta_url' }),
    cta_url: link(platformText(locale, 'cms.button_url'), { section: 'button', pairedWith: 'cta_label' }),
  }),

  // A comparison is one editorial thing — this without us, this with us — held
  // in one block. It was two feature_grids that only a `section` of
  // "comparison-against" and "comparison-for" told apart, so the document was
  // naming the component that drew it.
  comparison: blockDefinitionWithMetadata('comparison', platformText(locale, 'cms_metadata.registry.comparison_571527'), 'i-lucide-columns-2', platformText(locale, 'cms_metadata.registry.two_sides_set_against_each_other_79ce0d'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    problem_title: text(platformText(locale, 'cms_metadata.registry.without_heading_140729'), { section: 'without' }),
    problem_label: text(platformText(locale, 'cms_metadata.registry.without_label_768a43'), { section: 'without' }),
    problem_items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.without_7bc25f'), section: 'problem_items',
      of: { title: text(platformText(locale, 'cms.title'), { required: true }), description: prose(platformText(locale, 'cms.description')) },
    },
    solution_title: text(platformText(locale, 'cms_metadata.registry.with_heading_4eeec8'), { section: 'with' }),
    solution_label: text(platformText(locale, 'cms_metadata.registry.with_label_466d2f'), { section: 'with' }),
    solution_items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.with_b70872'), section: 'solution_items',
      of: { title: text(platformText(locale, 'cms.title'), { required: true }), description: prose(platformText(locale, 'cms.description')) },
    },
  }),

  // Numbers with what they count. Items are a value and its label, which is a
  // different thing from a feature's title and its prose.
  stat_grid: blockDefinitionWithMetadata('stat_grid', platformText(locale, 'cms_metadata.registry.stats_b4a736'), 'i-lucide-chart-no-axes-column-increasing', platformText(locale, 'cms_metadata.registry.figures_and_what_they_measure_aac78a'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    label: text(platformText(locale, 'cms.label'), { section: 'settings' }),
    // A video beside the figures: the figures then sit two by two on its right.
    video_url: link(platformText(locale, 'cms_metadata.registry.youtube_url_beside_the_figures_77132b'), { section: 'media' }),
    video_title: text(platformText(locale, 'cms_metadata.registry.video_title_ff9a99'), { section: 'media' }),
    video_playback: videoPlaybackField('media', locale),
    ...toneField(locale),
    items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.stats_b4a736'), section: 'items',
      of: { value: text(platformText(locale, 'cms_metadata.registry.figure_1f5be6'), { required: true }), title: text(platformText(locale, 'cms_metadata.registry.what_it_measures_c276e5'), { required: true }) },
    },
  }),

  // Something the reader can ask an assistant to do, and what happens when they
  // do. The prompt is the content; a feature grid has nothing like it.
  workflow_grid: blockDefinitionWithMetadata('workflow_grid', platformText(locale, 'cms_metadata.registry.workflows_e20736'), 'i-lucide-workflow', platformText(locale, 'cms_metadata.registry.things_to_ask_for_and_what_they_do_ce8784'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    label: text(platformText(locale, 'cms.label'), { section: 'settings' }),
    prompt_heading: text(platformText(locale, 'cms_metadata.registry.prompt_heading_5f2e22'), { section: 'prompts' }),
    cta_label: text(platformText(locale, 'cms.link_label'), { section: 'link', pairedWith: 'cta_url' }),
    cta_url: link(platformText(locale, 'cms.link_url'), { section: 'link', pairedWith: 'cta_label' }),
    items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.workflows_e20736'), section: 'items',
      of: {
        title: text(platformText(locale, 'cms.title'), { required: true }),
        prompt: prose(platformText(locale, 'cms_metadata.registry.what_to_ask_9f87c0')),
        description: prose(platformText(locale, 'cms_metadata.registry.what_happens_70fbb5')),
        icon: text(platformText(locale, 'cms.icon'), { translatable: false, section: 'icon' }),
      },
    },
  }),

  // Statements that take turns, each shown by its own three pictures: a wide
  // one, a tall one and a wide one. The pictures are the block's placements at
  // `items.<index>.left`, `.center` and `.right`.
  showcase: blockDefinitionWithMetadata('showcase', platformText(locale, 'cms_metadata.registry.showcase_9a15dc'), 'i-lucide-gallery-horizontal-end', platformText(locale, 'cms_metadata.registry.statements_that_take_turns_each_with_three_pictures_328213'), ALL_RECIPES, {
    items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.statements_85f86d'), section: 'items',
      of: {
        title: text(platformText(locale, 'cms.statement'), { required: true }),
        left: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.left_picture_wide_3d8168'), translatable: false, section: 'pictures', slot: 'left' },
        center: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.middle_picture_tall_4f66cc'), translatable: false, section: 'pictures', slot: 'center' },
        right: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.right_picture_wide_d62019'), translatable: false, section: 'pictures', slot: 'right' },
      },
    },
  }),

  // The languages a site is read in, each with a picture of the site in it and
  // the places its readers find it. A language's picture is the block's
  // placement at `items.<index>.image`.
  language_reach: blockDefinitionWithMetadata('language_reach', platformText(locale, 'cms.languages'), 'i-lucide-languages', platformText(locale, 'cms_metadata.registry.the_languages_your_site_speaks_and_where_each_is_found_97f9e7'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'copy' }),
    subtitle: text(platformText(locale, 'cms_metadata.registry.card_title_03449f'), { section: 'copy' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'copy' }),
    pin_label: text(platformText(locale, 'cms_metadata.registry.map_marker_label_013429'), { section: 'settings' }),
    items: {
      kind: 'list', label: platformText(locale, 'cms.languages'), section: 'items',
      of: {
        title: text(platformText(locale, 'cms.language_name'), { required: true }),
        locale: {
          kind: 'enum', label: platformText(locale, 'cms.language'), translatable: false, required: true,
          options: languageOptions(),
        },
        image: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.picture_of_the_site_in_this_language_ad3a3a'), translatable: false, section: 'image', slot: 'image' },
      },
    },
  }),

  // Numbered steps, each a link to where it is explained, beside two pictures
  // and one button. The pictures are the block's ordered `gallery` placement.
  steps: blockDefinitionWithMetadata('steps', platformText(locale, 'cms_metadata.registry.steps_1de3df'), 'i-lucide-list-ordered', platformText(locale, 'cms_metadata.registry.numbered_steps_that_link_to_how_each_is_done_53f622'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    gallery: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.pictures_1e6245'), translatable: false, section: 'pictures', slot: 'gallery' },
    items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.steps_1de3df'), section: 'items',
      of: { title: text(platformText(locale, 'cms.step'), { required: true }), url: link(platformText(locale, 'cms.link'), { section: 'copy' }) },
    },
    cta_label: text(platformText(locale, 'cms.button_label'), { section: 'button', pairedWith: 'cta_url' }),
    cta_url: link(platformText(locale, 'cms.button_url'), { section: 'button', pairedWith: 'cta_label' }),
  }),

  // A video with the points it makes.
  video_feature: blockDefinitionWithMetadata('video_feature', platformText(locale, 'cms.video_with_highlights'), 'i-lucide-clapperboard', platformText(locale, 'cms_metadata.registry.a_video_and_what_it_shows_a417d9'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    video_title: text(platformText(locale, 'cms_metadata.registry.video_title_ff9a99'), { section: 'video' }),
    video_url: link(platformText(locale, 'cms.authoring_youtube_link'), { section: 'video' }),
    upload_date: videoUploadDateField('video', locale),
    duration: videoDurationField('video', locale),
    gallery: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.pictures_1e6245'), translatable: false, section: 'video', slot: 'gallery' },
    items: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.points_77deab'), section: 'items',
      of: { title: text(platformText(locale, 'cms.title'), { required: true }), description: prose(platformText(locale, 'cms.description')) },
    },
  }),

  // A picture and the words beside it — "Media & Text" in WordPress, "Image
  // with text" in Shopify. It exists because a brand story is one editorial
  // thing and was stored as three unrelated blocks (`story.title`,
  // `story.image`, `story.body`) that the renderer re-assembled at display
  // time, in the alphabetical order the migration wrote them.
  media_text: blockDefinitionWithMetadata('media_text', platformText(locale, 'cms_metadata.registry.image_with_text_fd4558'), 'i-lucide-panels-top-left', platformText(locale, 'cms_metadata.registry.a_picture_and_the_words_beside_it_c8a97b'), ALL_RECIPES, {
    layout: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', options: [
      { value: 'standard', label: platformText(locale, 'cms_metadata.registry.standard_ef6691') }, { value: 'editorial', label: platformText(locale, 'cms_metadata.registry.editorial_5ad6a4'), platformOnly: true },
      { value: 'wide_image', label: platformText(locale, 'cms_metadata.registry.wide_image') },
    ] },
    tone: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.background_ea2b8a'), translatable: false, section: 'settings', options: [
      { value: 'light', label: platformText(locale, 'cms_metadata.account.theme_light') }, { value: 'dark', label: platformText(locale, 'cms_metadata.account.theme_dark') },
    ] },
    ...productImageFields(locale),
    title: text(platformText(locale, 'cms.title')),
    body: prose(platformText(locale, 'cms_metadata.registry.text_71988c')),
    stars: { ...starsField(locale), availableWhen: { field: 'layout', equals: ['wide_image'] } },
    details: { kind: 'markdown', label: platformText(locale, 'cms.details'), section: 'copy', availableWhen: { field: 'layout', equals: ['wide_image'] } },
    media: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.image_or_video_29df49'), translatable: false, section: 'image', slot: 'media', accept: 'any' },
    label: text(platformText(locale, 'cms.link_label'), { section: 'link', pairedWith: 'url' }),
    url: link(platformText(locale, 'cms.link_url'), { section: 'link', pairedWith: 'label' }),
    secondary_label: text(platformText(locale, 'cms_metadata.registry.second_button_label_5c348a'), { section: 'second_button', pairedWith: 'secondary_url' }),
    secondary_url: link(platformText(locale, 'cms_metadata.registry.second_button_url_5ca659'), { section: 'second_button', pairedWith: 'secondary_label' }),
    eyebrow: text(platformText(locale, 'cms_metadata.registry.product_name_bfa93e')),
    caption: text(platformText(locale, 'cms_metadata.registry.example_caption_07ab52'), { section: 'examples' }),
    example_type: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.example_type_b3042b'), translatable: false, section: 'examples', options: [
      { value: 'websites', label: platformText(locale, 'cms_metadata.registry.website_examples_ee7dd3') },
      { value: 'posts', label: platformText(locale, 'cms_metadata.registry.photos_and_posts_c44d83') },
      { value: 'app_screens', label: platformText(locale, 'cms_metadata.registry.app_screenshots_52cfe0') },
    ] },
    items: { kind: 'list', label: platformText(locale, 'cms_metadata.registry.details_examples_12a888'), section: 'items', of: {
      title: text(platformText(locale, 'cms.title'), { required: true }),
      description: prose(platformText(locale, 'cms.description')),
      image: { kind: 'media', label: platformText(locale, 'cms_metadata.registry.picture_9a1c54'), translatable: false, slot: 'image' },
    } },
  }),

  // The form a visitor writes in. What it asks is the organization's inquiry
  // form — its contact fields and the organization's own questions, owned by
  // the organization's inquiry settings, never stored here. The block says where
  // on a page the form sits, its heading, and optionally an offering whose
  // booking flow a visitor can enter instead (a quote request beside "book an
  // assessment").
  contact_form: blockDefinitionWithMetadata('contact_form', platformText(locale, 'cms_metadata.registry.contact_form_2520a0'), 'i-lucide-mail', platformText(locale, 'cms_metadata.registry.a_form_a_visitor_writes_in_d91b2d'), ['contact', 'custom', 'home', 'services', 'about'], {
    title: text(platformText(locale, 'cms.title'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    booking_product_id: { kind: 'reference', label: platformText(locale, 'cms_metadata.registry.bookable_offering_a729ef'), translatable: false, section: 'booking', reference: 'product' },
    booking_label: text(platformText(locale, 'cms_metadata.registry.booking_link_label_79ee65'), { section: 'booking' }),
  }, { accessibility: 'inherited', seo: 'none' }),

  subscribe: blockDefinitionWithMetadata('subscribe', platformText(locale, 'cms_metadata.registry.newsletter_signup_6e2b7b'), 'i-lucide-mail-plus', platformText(locale, 'cms_metadata.registry.visitors_confirm_their_email_to_receive_this_business_s_articles_135b1c'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms.title'), { required: true }),
    description: prose(platformText(locale, 'cms.description')),
    consent: prose(platformText(locale, 'cms_metadata.registry.consent_d37e0c'), { required: true, description: platformText(locale, 'cms_metadata.registry.explain_that_the_visitor_agrees_to_receive_this_business_s_email_newsletter_d00250') }),
    label: text(platformText(locale, 'cms.button_label'), { required: true }),
    confirmation: prose(platformText(locale, 'cms_metadata.registry.confirmation_message_b736b1'), { required: true, description: platformText(locale, 'cms_metadata.registry.ask_the_visitor_to_open_the_confirmation_email_they_are_subscribed_only_cfcf53') }),
  }, { accessibility: 'inherited', seo: 'none' }),

  team_grid: blockDefinitionWithMetadata('team_grid', platformText(locale, 'cms.team'), 'i-lucide-users', platformText(locale, 'cms_metadata.registry.the_people_behind_the_business_f75e27'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    // Large photos one person per row, or small round photos in two columns beside the title.
    layout: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.layout_a51190'), translatable: false, section: 'settings', default: 'rows', options: [
      { value: 'rows', label: platformText(locale, 'cms_metadata.registry.large_photos_7dc028') }, { value: 'compact', label: platformText(locale, 'cms_metadata.registry.compact_994526') },
    ] },
    ...toneField(locale),
    items: {
      kind: 'list', label: platformText(locale, 'vertical.agency.people'), section: 'items',
      of: {
        // A person's own name is translated too: a Japanese or Thai site writes
        // it in its own script rather than transliterating at read time.
        first_name: text(platformText(locale, 'cms.first_name'), { required: true }),
        last_name: text(platformText(locale, 'cms.last_name')),
        title: text(platformText(locale, 'cms_metadata.registry.team_person_job_title')),
        bio: prose(platformText(locale, 'cms.bio')),
        media: { kind: 'media', label: platformText(locale, 'cms.photo'), translatable: false, section: 'image', slot: 'image' },
      },
    },
  }),

  testimonial_grid: blockDefinitionWithMetadata('testimonial_grid', platformText(locale, 'cms.reviews'), 'i-lucide-quote', platformText(locale, 'cms_metadata.registry.the_site_s_published_reviews_49a511'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    ...toneField(locale),
  }),

  donation_choices: blockDefinitionWithMetadata('donation_choices', platformText(locale, 'cms_metadata.registry.donation_amounts_4559cc'), 'i-lucide-hand-heart', platformText(locale, 'cms_metadata.registry.the_amounts_a_donor_may_choose_6f6607'), ['donate'], {
    title: text(platformText(locale, 'cms.title')),
    description: prose(platformText(locale, 'cms.description')),
    destination: link(platformText(locale, 'cms_metadata.registry.destination_293d40'), { section: 'destination' }),
    tiers: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.amounts_eea6a2'), section: 'tiers',
      // The editor writes amount/title/description. The old declaration named a
      // `label` key that nothing writes, so no tier was ever translatable.
      of: {
        amount: { kind: 'text', label: platformText(locale, 'cms.amount'), translatable: false, section: 'copy' },
        title: text(platformText(locale, 'cms.title'), { required: true }),
        description: prose(platformText(locale, 'cms.description')),
        // A tier with a badge ("Most popular") is the one the page highlights.
        badge: text(platformText(locale, 'cms_metadata.registry.badge_002474')),
        icon: text(platformText(locale, 'cms.icon'), { translatable: false, section: 'icon' }),
      },
    },
    // A donate page is a recipe the template guarantees, and NCLS's is stored
    // as a `system` page like every other recipe page on that site. Restricting
    // this block to `recipe` pages made that page unsaveable: the writer
    // validates every block on write, so the whole document was refused. The
    // recipe list above is the gate that matters.
  }, { allowedPageTypes: ['custom', 'recipe', 'system'] }),

  page_grid: blockDefinitionWithMetadata('page_grid', platformText(locale, 'cms.pages'), 'i-lucide-files', platformText(locale, 'cms_metadata.registry.cards_linking_to_other_pages_b1e907'), ['home', 'about', 'pricing', 'custom', 'services'], {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    accent: text(platformText(locale, 'cms_metadata.registry.emphasised_phrase_32e30b'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    page_ids: { kind: 'reference', label: platformText(locale, 'cms.pages'), required: true, min: 1, translatable: false, section: 'pages', reference: 'page' },
    ...toneField(locale),
  }, { allowedPageTypes: ['custom', 'recipe', 'system'] }),

  product_grid: blockDefinitionWithMetadata('product_grid', platformText(locale, 'site.footer.products'), 'i-lucide-package', platformText(locale, 'cms_metadata.registry.cards_linking_to_products_or_the_visitor_s_recently_viewed_products_70db85'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    source: { kind: 'enum', label: platformText(locale, 'cms_metadata.registry.products_to_show_75661d'), translatable: false, section: 'settings', default: 'manual',
      options: [{ value: 'manual', label: platformText(locale, 'cms_metadata.registry.selected_products_or_collection_8d4121') }, { value: 'recently_viewed', label: platformText(locale, 'cms_metadata.registry.recently_viewed_and_items_left_in_the_cart_55ed98') }] },
    collection_id: { kind: 'reference', label: platformText(locale, 'cms.collection'), translatable: false, section: 'products', reference: 'collection', availableWhen: { field: 'source', equals: ['manual'] } },
    product_ids: { kind: 'reference', label: platformText(locale, 'site.footer.products'), translatable: false, section: 'products', reference: 'product', availableWhen: { field: 'source', equals: ['manual'] } },
  }, { allowedPageTypes: ['custom', 'recipe', 'system'] }),

  location_grid: blockDefinitionWithMetadata('location_grid', platformText(locale, 'cms.locations'), 'i-lucide-map-pin', platformText(locale, 'cms_metadata.registry.cards_linking_to_locations_573783'), ['home', 'about', 'contact', 'custom'], {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    location_ids: { kind: 'reference', label: platformText(locale, 'cms.locations'), translatable: false, section: 'locations', reference: 'location' },
  }, { allowedPageTypes: ['custom', 'recipe', 'system'] }),

  // The organization's short posts, read from the same feed /posts shows. The
  // block holds what the author chose — its heading, how many, which location,
  // an optional button — and never a copy of a post.
  social_posts: blockDefinitionWithMetadata('social_posts', platformText(locale, 'cms_metadata.registry.social_posts_65276e'), 'i-lucide-megaphone', platformText(locale, 'cms_metadata.registry.the_latest_short_posts_with_their_photos_dates_and_where_else_they_2d16e6'), ALL_RECIPES, {
    title: text(platformText(locale, 'cms_metadata.registry.section_title_13666c'), { section: 'settings' }),
    description: prose(platformText(locale, 'cms.description'), { section: 'settings' }),
    limit: { kind: 'number', label: platformText(locale, 'cms_metadata.registry.how_many_posts_921941'), translatable: false, section: 'posts', min: 1, max: SOCIAL_POSTS_BLOCK_MAX, default: String(SOCIAL_POSTS_BLOCK_DEFAULT) },
    location_id: { kind: 'reference', label: platformText(locale, 'cms.location'), translatable: false, section: 'posts', reference: 'location' },
    call_to_action: {
      kind: 'record', label: platformText(locale, 'cms.button'), section: 'button',
      of: { label: text(platformText(locale, 'cms.button_label'), { section: 'button', pairedWith: 'url' }), url: link(platformText(locale, 'cms.button_url'), { pairedWith: 'label' }) },
    },
  }),

  // An article block, not a page block: it is registered so that one list of
  // block types is the only list, and refused on every page by holding no
  // recipe and no page type. Before this it existed only in the server's own
  // type list, so a page carrying one threw "not registered" on read instead of
  // being refused on write.
  ai_assistance: blockDefinitionWithMetadata('ai_assistance', platformText(locale, 'cms_metadata.registry.ask_ai_ea9e45'), 'i-lucide-sparkles', platformText(locale, 'cms_metadata.registry.suggested_prompts_for_an_assistant_e795a8'), [], {
    label: text(platformText(locale, 'cms.label'), { section: 'settings' }),
    intro: prose(platformText(locale, 'cms_metadata.registry.intro_24601b'), { section: 'settings' }),
    prompts: {
      kind: 'list', label: platformText(locale, 'cms_metadata.registry.prompts_5f2e66'), section: 'items',
      of: {
        title: text(platformText(locale, 'cms.title'), { required: true }),
        prompt: prose(platformText(locale, 'cms_metadata.registry.prompt_5c3912')),
        description: prose(platformText(locale, 'cms.description')),
        copy_label: text(platformText(locale, 'cms_metadata.registry.copy_button_label_e56686')),
      },
    },
  }, { allowedPageTypes: [] }),

  // The full transcript of the article's video, collapsed behind its label.
  // An article block like ai_assistance: no recipe and no page type.
  transcript: blockDefinitionWithMetadata('transcript', platformText(locale, 'cms_metadata.registry.transcript_721164'), 'i-lucide-captions', platformText(locale, 'cms_metadata.registry.the_full_transcript_of_the_article_s_video_collapsed_until_opened_91a620'), [], {
    label: text(platformText(locale, 'cms.label'), { section: 'settings' }),
    markdown: { kind: 'markdown', label: platformText(locale, 'cms_metadata.registry.transcript_721164'), required: true, section: 'content' },
  }, { allowedPageTypes: [] }),
}), { getKey: (locale: string = 'en') => locale })

let languages: Array<{ value: string; label: string }> | undefined
/** One Intl.DisplayNames names every language; constructing one per language is what made this table cost milliseconds at startup. */
function languageOptions() {
  if (languages) return languages
  const names = new Intl.DisplayNames('en', { type: 'language' })
  languages = PLATFORM_LOCALES.map(({ locale }) => ({ value: locale, label: names.of(locale)! }))
  return languages
}

const EMBEDDED_MEDIA_FIELDS = new Set(['asset_id', 'asset_ids', 'image_url', 'public_url', 'thumbnail_url', 'media'])

export function assertNoEmbeddedMediaFields(value: unknown, path = 'data'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoEmbeddedMediaFields(item, `${path}[${index}]`))
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (EMBEDDED_MEDIA_FIELDS.has(key)) throw new Error(`${path}.${key} must use the block media array.`)
    assertNoEmbeddedMediaFields(item, `${path}.${key}`)
  }
}

export function isTenantPageBlockAllowed(
  definitionOrType: TenantPageBlockDefinition | TenantPageBlockType,
  recipe: string | null | undefined,
  pageType: TenantPageType,
  vertical?: string | null,
): boolean {
  const definition = typeof definitionOrType === 'string'
    ? tenantPageBlockRegistry()[definitionOrType]
    : definitionOrType
  const normalizedRecipe = recipe?.trim().toLowerCase() || 'custom'
  return Boolean(definition)
    && (definition.type !== 'location_grid' || hasPublicLocationPages(vertical))
    && definition.allowedRecipes.includes(normalizedRecipe)
    && definition.allowedPageTypes.includes(pageType)
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object.')
  return value as Record<string, unknown>
}

function asString(value: unknown, label: string, required = false): string | null {
  if (value == null || value === '') {
    if (required) throw new Error(label + ' is required.')
    return null
  }
  if (typeof value !== 'string') throw new Error(label + ' must be a string.')
  return value.trim()
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

function blockDefinitionWithMetadata(
  type: TenantPageBlockType,
  label: string,
  icon: string,
  description: string,
  allowedRecipes: readonly string[],
  fields: Readonly<Record<string, TenantPageField>>,
  options: Partial<Pick<TenantPageBlockDefinition, 'accessibility' | 'seo' | 'allowedPageTypes'>> = {},
): TenantPageBlockDefinition {
  return {
    type,
    label,
    icon,
    description,
    schemaVersion: TENANT_PAGE_SCHEMA_VERSION,
    allowedRecipes,
    allowedPageTypes: options.allowedPageTypes ?? TENANT_PAGE_TYPES,
    fields,
    accessibility: options.accessibility ?? 'required',
    seo: options.seo ?? 'inherited',
  }
}


/** A link a page cannot open, so an editor can say so in its own words. */
export class InvalidSiteLinkError extends Error {
  constructor() { super('Enter a valid link: HTTP or HTTPS, email, phone, SMS, a site path or an in-page anchor.') }
}

// The platform hero's scene layers (components/platform/marketing/PlatformCoastalScene.vue): the platform's own pages carry them and no editor writes them.
const HERO_SCENE_SLOT = /^parallax_(sky|clouds|mountains|far_trees|building_trees|foreground)(_(xxs|xs|sm|md|lg))?$/

/**
 * The picture slots a block type has, from its own fields: a media field's
 * slot, and a list item's media field as `<list>.<index>.<slot>`. A picture in
 * any other slot is one nothing on the page draws, so writers refuse it.
 */
export function blockMediaSlots(type: TenantPageBlockType, page?: TenantPageFieldContext) {
  const fields = tenantPageBlockRegistry()[type].fields
  const fixed = Object.values(fields).filter(field => field.kind === 'media' && field.slot && tenantPageFieldAvailable(field, page)).map(field => field.slot!)
  const listed = Object.entries(fields).flatMap(([key, field]) => field.kind === 'list' && field.of
    ? Object.values(field.of).filter(item => item.kind === 'media' && item.slot).map(item => ({ name: `${key}.<n>.${item.slot}`, pattern: new RegExp(`^${key}\\.\\d+\\.${item.slot}$`) }))
    : [])
  return {
    fixed,
    names: [...fixed, ...listed.map(item => item.name)],
    accepts: (slot: string) => fixed.includes(slot) || listed.some(item => item.pattern.test(slot)) || (type === 'hero' && HERO_SCENE_SLOT.test(slot)),
  }
}

export function validateContentBlockData(type: string, data: Record<string, unknown>): Record<string, unknown> {
  const fields = tenantPageBlockRegistry()[type as TenantPageBlockType]?.fields
  if (!fields) throw new Error(`Block type ${type} is not registered.`)
  const checkLinks = (shape: Record<string, TenantPageField>, record: Record<string, unknown>) => {
    for (const [key, field] of Object.entries(shape)) {
      const value = record[key]
      if (field.kind === 'markdown' && typeof value === 'string') {
        marked.walkTokens(marked.lexer(value), token => {
          if (token.type === 'link' && !isSiteLink(token.href)
            || token.type === 'html' && [...token.text.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)].some(match => !isSiteLink(decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '')))) {
            throw new InvalidSiteLinkError()
          }
        })
      }
      if (field.kind === 'url' && typeof value === 'string' && value) {
        const video = key === 'video_url' || type === 'video' && key === 'url'
        if (video && !youTubeVideoId(value)) throw new Error('Enter a YouTube video link.')
        if (!video && !isSiteLink(value)) throw new InvalidSiteLinkError()
      }
      if (field.of && value && typeof value === 'object') {
        for (const item of Array.isArray(value) ? value : [value]) if (item && typeof item === 'object') checkLinks(field.of, item as Record<string, unknown>)
      }
    }
  }
  checkLinks(fields, data)
  for (const key of Object.keys(data)) {
    const field = fields[key]
    if (!field || field.kind === 'media' || field.store === 'level') throw new Error(`${type}.${key} is not a stored field.`)
  }
  assertNoEmbeddedMediaFields(data, type)
  for (const [key, field] of Object.entries(fields)) {
    const value = data[key]
    if (value === undefined && !field.required) continue
    if (['text', 'markdown', 'url', 'enum'].includes(field.kind) && value !== undefined && value !== null && typeof value !== 'string') {
      throw new Error(`${type}.${key} must be a string.`)
    }
    if (field.kind === 'reference') {
      if (key.endsWith('_ids')) {
        if (field.required && (!Array.isArray(value) || value.length < (field.min ?? 1))) throw new Error(`${type}.${key} requires at least ${field.min ?? 1} item.`)
        if (value !== undefined && (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim()))) throw new Error(`${type}.${key} must be an array of non-empty strings.`)
      } else if (value !== undefined && value !== null && typeof value !== 'string') throw new Error(`${type}.${key} must be a string.`)
    }
    if (field.kind === 'record' && field.of && value !== undefined && value !== null) {
      if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${type}.${key} must be an object.`)
      for (const [part, partValue] of Object.entries(value as Record<string, unknown>)) {
        const partField = field.of[part]
        if (!partField) throw new Error(`${type}.${key}.${part} is not a field. ${key} takes: ${Object.keys(field.of).join(', ')}.`)
        if (partValue === undefined || partValue === null) continue
        if (partField.kind === 'enum' && partField.options && !partField.options.some(option => option.value === partValue)) {
          throw new Error(`${type}.${key}.${part} must be one of: ${partField.options.map(option => option.value).join(', ')}.`)
        }
        if (partField.kind === 'number' && (typeof partValue !== 'number' || !Number.isInteger(partValue)
          || (partField.min !== undefined && partValue < partField.min) || (partField.max !== undefined && partValue > partField.max))) {
          throw new Error(`${type}.${key}.${part} must be a whole number from ${partField.min ?? 0} to ${partField.max ?? 'any'}.`)
        }
        if (['text', 'markdown', 'url'].includes(partField.kind) && typeof partValue !== 'string') throw new Error(`${type}.${key}.${part} must be a string.`)
      }
    }
    if (field.kind === 'calculator' && value !== undefined && value !== null) {
      for (const row of pricingCalculatorRows(pricingCalculatorConfig(value))) row.slice(1).forEach(value => parsePricingAmount(value))
    }
    if (field.kind !== 'list') continue
    if (field.required && (!Array.isArray(value) || value.length < (field.min ?? 1))) throw new Error(`${type}.${key} requires at least ${field.min ?? 1} item.`)
    if (!Array.isArray(value)) throw new Error(`${type}.${key} must be an array.`)
    if (!field.of) {
      if (value.some(item => typeof item !== 'string')) throw new Error(`${type}.${key} must be an array of strings.`)
      continue
    }
    if (value.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw new Error(`${type}.${key} must be an array of objects.`)
    for (const [index, item] of (value as Record<string, unknown>[]).entries()) {
      for (const [itemKey, itemField] of Object.entries(field.of)) {
        const itemValue = item[itemKey]
        if (itemField.required && (typeof itemValue !== 'string' || !itemValue.trim())) throw new Error(`${type}.${key}[${index}].${itemKey} is required.`)
        if (itemValue !== undefined && itemValue !== null && ['text', 'markdown', 'url', 'enum'].includes(itemField.kind) && typeof itemValue !== 'string') {
          throw new Error(`${type}.${key}[${index}].${itemKey} must be a string.`)
        }
        if (itemField.kind === 'enum' && itemField.options && !itemField.options.some(option => option.value === itemValue)) {
          throw new Error(`${type}.${key}[${index}].${itemKey} must be one of: ${itemField.options.map(option => option.value).join(', ')}.`)
        }
      }
    }
  }
  // Testimonial grids select canonical read-only records; they never store copies.
  if (type === 'testimonial_grid') {
    if (data.items !== undefined) throw new Error(`${type}.items is not stored; reviews are read-only records.`)
  }
  if (type === 'faq') {
    if (!FAQ_BLOCK_SOURCES.some(source => source === data.source)) throw new Error('faq.source must select page_qa or organization_qa.')
  }
  if (type === 'social_posts') {
    // A new block shows six; a stored one keeps the number it was given.
    if (data.limit === undefined) data = { ...data, limit: SOCIAL_POSTS_BLOCK_DEFAULT }
    // An empty location choice is the organization-wide feed; so is an empty button.
    if (data.location_id === '') { const { location_id: _none, ...rest } = data; data = rest }
    if (data.call_to_action === null || data.call_to_action && typeof data.call_to_action === 'object' && !Array.isArray(data.call_to_action)
      && Object.values(data.call_to_action).every(part => typeof part === 'string' && !part.trim())) { const { call_to_action: _none, ...rest } = data; data = rest }
    const unknown = Object.keys(data).find(key => !['title', 'description', 'limit', 'location_id', 'call_to_action', 'background'].includes(key))
    if (unknown) throw new Error(`social_posts.${unknown} is not stored; the posts are read from the organization's feed.`)
    if (!Number.isInteger(data.limit) || (data.limit as number) < 1 || (data.limit as number) > SOCIAL_POSTS_BLOCK_MAX) {
      throw new Error(`social_posts.limit must be a whole number from 1 to ${SOCIAL_POSTS_BLOCK_MAX}.`)
    }
    if (data.location_id !== undefined && data.location_id !== null && (typeof data.location_id !== 'string' || !data.location_id.trim())) {
      throw new Error('social_posts.location_id must be a location id or null.')
    }
    if (data.call_to_action !== undefined && data.call_to_action !== null) {
      const action = data.call_to_action as Record<string, unknown>
      if (!action || typeof action !== 'object' || Array.isArray(action) || Object.keys(action).some(key => key !== 'label' && key !== 'url')
        || typeof action.label !== 'string' || !action.label.trim() || typeof action.url !== 'string' || !action.url.trim()) {
        throw new Error('social_posts.call_to_action must carry a label and a url.')
      }
    }
  }
  if (type === 'transcript' && (typeof data.markdown !== 'string' || !data.markdown.trim())) {
    throw new Error('transcript.markdown is required: paste the transcript text.')
  }
  if (type === 'video') {
    if (!youTubeVideoId(data.url)) throw new Error('video.url must be a YouTube video URL.')
    if (typeof data.title !== 'string' || !data.title.trim()) throw new Error('video.title is required.')
  }
  if (type === 'video_feature' && data.video_url && !youTubeVideoId(data.video_url)) {
    throw new Error('video_feature.video_url must be a YouTube video URL.')
  }
  if ((type === 'video' || type === 'video_feature') && data.upload_date && !videoUploadDate(data.upload_date)) {
    throw new Error(`${type}.upload_date must be a date written YYYY-MM-DD.`)
  }
  if ((type === 'video' || type === 'video_feature') && data.duration != null && data.duration !== '') {
    const duration = videoDuration(data.duration)
    if (!duration) throw new Error(`${type}.duration must be a length written 12:30, 1:02:03 or PT12M30S.`)
    data = { ...data, duration }
  }
  return { ...data }
}

export function createTenantPageBlock(type: TenantPageBlockType, data: Record<string, unknown> = {}, position = 0): TenantPageBlock {
  if (!Object.hasOwn(tenantPageBlockRegistry(), type)) throw new Error('Unsupported tenant page block type: ' + type)
  return { id: crypto.randomUUID(), type, position, level: type === 'heading' ? 2 : null, data: { ...data }, media: [] }
}

export type LocalizedContentFieldSegment = string | '*'

/** Plain text is interpolated; Markdown is parsed and sanitized. */
export type ContentTextFormat = 'plain' | 'markdown'

export interface ContentBlockTextField {
  /** Path into the block's data. `*` walks every element of an array. */
  readonly path: readonly LocalizedContentFieldSegment[]
  readonly format: ContentTextFormat
}

/** The block registry owns the text fields shared by authoring and localization. */
function blockTextFields(fields: Readonly<Record<string, TenantPageField>>, prefix: LocalizedContentFieldSegment[] = []): ContentBlockTextField[] {
  const collected: ContentBlockTextField[] = []
  for (const [key, field] of Object.entries(fields)) {
    if (field.translatable === false) continue
    if (field.kind === 'list') {
      // A list of records describes its item's fields; a list of plain strings
      // is itself the text — how_to's tools and supplies are the latter.
      if (field.of) collected.push(...blockTextFields(field.of, [...prefix, key, '*']))
      else collected.push({ path: [...prefix, key, '*'], format: 'plain' })
      continue
    }
    // A record is one object of named fields — a button's label and url.
    if (field.kind === 'record') {
      if (field.of) collected.push(...blockTextFields(field.of, [...prefix, key]))
      continue
    }
    if (field.kind !== 'text' && field.kind !== 'markdown') continue
    collected.push({ path: [...prefix, key], format: field.kind === 'markdown' ? 'markdown' : 'plain' })
  }
  return collected
}

const contentBlockTextFields = memoize(() => Object.fromEntries<readonly ContentBlockTextField[]>(
  Object.entries(tenantPageBlockRegistry()).map(([type, definition]) => [type, blockTextFields(definition.fields)]),
) as Record<TenantPageBlockType, readonly ContentBlockTextField[]>, { getKey: () => 'en' })

export type ContentFieldPath = ReadonlyArray<string | number>

/** Resolves declared field patterns against the array indices a block holds. */
export function expandContentFieldPath(
  data: Record<string, unknown>,
  pattern: readonly LocalizedContentFieldSegment[],
  path: ContentFieldPath = [],
): ContentFieldPath[] {
  const [segment, ...remaining] = pattern
  if (segment === undefined) return [path]
  if (segment !== '*') return expandContentFieldPath(data, remaining, [...path, segment])
  const collection = readContentFieldValue(data, path)
  if (!Array.isArray(collection)) return []
  return collection.flatMap((_, index) => expandContentFieldPath(data, remaining, [...path, index]))
}

export function readContentFieldValue(data: Record<string, unknown>, path: ContentFieldPath): unknown {
  let value: unknown = data
  for (const segment of path) {
    if (typeof segment === 'number') {
      if (!Array.isArray(value)) return undefined
      value = value[segment]
    } else {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
      value = (value as Record<string, unknown>)[segment]
    }
  }
  return value
}

export interface TenantPageLocalizedTextField {
  path: Array<string | number>
  label: string
  value: string
}

export function tenantPageLocalizedTextFields(block: TenantPageBlock, locale = 'en'): TenantPageLocalizedTextField[] {
  return contentBlockTextFields()[block.type].flatMap(({ path: pattern }) => {
    let fields = tenantPageBlockRegistry(locale)[block.type].fields
    let field: TenantPageField | undefined
    for (const key of pattern) {
      if (key === '*') continue
      field = fields[key]
      if (!field) throw new Error(`Unknown localized page field: ${pattern.join('.')}`)
      fields = field.of ?? {}
    }
    if (!field) throw new Error('Localized page field path is empty.')
    const label = field.label
    return expandContentFieldPath(block.data, pattern).flatMap(path => {
      const value = readContentFieldValue(block.data, path)
      return typeof value === 'string' ? [{ path: [...path], label, value }] : []
    })
  })
}

export function writeTenantPageLocalizedText(block: TenantPageBlock, path: readonly (string | number)[], value: string): void {
  if (path.length === 0) throw new Error('Localized page field path is empty.')
  let target: unknown = block.data
  for (const segment of path.slice(0, -1)) {
    if (!target || typeof target !== 'object') throw new Error('Localized page field path is invalid.')
    target = (target as Record<string | number, unknown>)[segment]
  }
  if (!target || typeof target !== 'object') throw new Error('Localized page field path is invalid.')
  ;(target as Record<string | number, unknown>)[path[path.length - 1]!] = value
}

export function tenantPageTranslationSourceBlockId(block: TenantPageBlock): string {
  const value = block.source_block_id
  if (typeof value !== 'string' || !value) {
    throw new Error('A translated page block is missing its canonical source block identity.')
  }
  return value
}

function pageFieldPathKey(path: readonly (string | number)[]): string {
  return JSON.stringify(path)
}

function blankTenantPageTranslationBlock(block: TenantPageBlock, id: string = crypto.randomUUID()): TenantPageBlock {
  const translated = {
    ...block,
    id,
    source_block_id: block.id,
    data: structuredClone(block.data),
    media: block.media.map(item => ({ ...item, alt_text: null })),
  }
  for (const field of tenantPageLocalizedTextFields(translated)) writeTenantPageLocalizedText(translated, field.path, '')
  return translated
}

export function createTenantPageTranslationBlocks(blocks: readonly TenantPageBlock[]): TenantPageBlock[] {
  return alignTenantPageTranslationBlocks(blocks, [])
}

export function alignTenantPageTranslationBlocks(
  sourceBlocks: readonly TenantPageBlock[],
  translatedBlocks: readonly TenantPageBlock[],
): TenantPageBlock[] {
  const translatedBySourceId = new Map<string, TenantPageBlock>()
  for (const block of translatedBlocks) {
    const sourceBlockId = tenantPageTranslationSourceBlockId(block)
    if (translatedBySourceId.has(sourceBlockId)) {
      throw new Error(`Multiple translated page blocks reference source block ${sourceBlockId}.`)
    }
    translatedBySourceId.set(sourceBlockId, block)
  }

  const alignedBlocks = sourceBlocks.map((source, position) => {
    const translated = translatedBySourceId.get(source.id)
    if (!translated) return { ...blankTenantPageTranslationBlock(source), position }
    if (translated.type !== source.type) {
      throw new Error(`Translated page block ${translated.id} does not match source block ${source.id}.`)
    }

    const aligned = blankTenantPageTranslationBlock(source, translated.id)
    const translatedFields = new Map(tenantPageLocalizedTextFields(translated)
      .map(field => [pageFieldPathKey(field.path), field.value]))
    for (const field of tenantPageLocalizedTextFields(source)) {
      const translatedValue = translatedFields.get(pageFieldPathKey(field.path))
      if (translatedValue !== undefined) writeTenantPageLocalizedText(aligned, field.path, translatedValue)
    }
    return { ...aligned, position }
  })
  const alignedBySourceId = new Map(alignedBlocks.map(block => [block.source_block_id, block.id]))
  for (const block of alignedBlocks) {
    if (!block.parent_block_id) continue
    const parent = alignedBySourceId.get(block.parent_block_id)
    if (!parent) throw new Error('A translated page block is missing its parent block.')
    block.parent_block_id = parent
  }
  return alignedBlocks
}

export function normalizeTenantPageBlocks(value: unknown, page?: TenantPageFieldContext): TenantPageBlock[] {
  if (!Array.isArray(value)) throw new Error('blocks must be an array.')
  if (value.length > 50) throw new Error('A page may contain at most 50 blocks.')
  return value.map((rawBlock, index) => {
    const block = asRecord(rawBlock, 'blocks[' + index + ']')
    const type = asString(block.type, 'blocks[' + index + '].type', true) as TenantPageBlockType
    if (!Object.hasOwn(tenantPageBlockRegistry(), type)) throw new Error('blocks[' + index + '].type "' + type + '" is not registered.')
    const id = asString(block.id, 'blocks[' + index + '].id') || crypto.randomUUID()
    const sourceBlockId = block.source_block_id == null ? null : asString(block.source_block_id, 'blocks[' + index + '].source_block_id', true)
    const parentBlockId = block.parent_block_id == null ? null : asString(block.parent_block_id, 'blocks[' + index + '].parent_block_id', true)
    const position = block.position === undefined ? index : block.position
    if (typeof position !== 'number' || !Number.isSafeInteger(position)) throw new Error(`blocks[${index}].position must be an integer.`)
    const level = block.level ?? null
    if (level !== null && (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6)) throw new Error(`blocks[${index}].level must be null or an integer from 1 to 6.`)
    const data = asRecord(block.data ?? {}, 'blocks[' + index + '].data')
    const media = block.media === undefined ? [] : block.media
    if (!Array.isArray(media)) throw new Error('blocks[' + index + '].media must be an array.')
    const normalizedMedia = media.map((rawMedia, mediaIndex) => {
      const item = asRecord(rawMedia, `blocks[${index}].media[${mediaIndex}]`)
      const assetId = asString(item.asset_id, `blocks[${index}].media[${mediaIndex}].asset_id`, true)!
      const slot = asString(item.slot, `blocks[${index}].media[${mediaIndex}].slot`, true)!
      return { asset_id: assetId, slot, sort_order: mediaIndex }
    })
    const slots = blockMediaSlots(type, page)
    const stray = normalizedMedia.find(item => !slots.accepts(item.slot))
    if (stray) throw new Error(`blocks[${index}].media: a ${type} block has no "${stray.slot}" picture. Its pictures go in: ${slots.names.join(', ') || 'none'}.`)
    if (byteLength(data) > 32 * 1024) throw new Error('blocks[' + index + '] exceeds the 32KB payload limit.')
    const normalized = validateContentBlockData(type, data)
    return { id, source_block_id: sourceBlockId, parent_block_id: parentBlockId, level, type, position, data: normalized, media: normalizedMedia }
  })
}

export function normalizeTenantPagePath(value: string): string {
  const path = value.trim().replace(/\\+/g, '/').replace(/\/+/g, '/').replace(/\/$/, '') || '/'
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Page paths must be rooted and normalized.')
  if (path.includes('?') || path.includes('#')) throw new Error('Page paths may not contain query strings or fragments.')
  return path
}

export function blockDefinition(type: TenantPageBlockType, locale = 'en'): TenantPageBlockDefinition {
  return tenantPageBlockRegistry(locale)[type]
}

