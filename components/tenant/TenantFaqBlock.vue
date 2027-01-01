<template>
  <section
    v-if="items.length || embedded"
    :id="isPlatform ? undefined : 'faq'"
    class="kc-faq"
    :class="{ 'kc-faq--cards': cards, 'kc-faq--platform': isPlatform, 'kc-faq--pricing': isPlatform && page.path === '/pricing', 'kc-faq--tenant': !isPlatform, 'kc-faq--embedded': embedded }"
    :aria-label="heading"
    :data-parity-section="isPlatform ? 'faq' : 'qa'"
  >
    <div class="kc-faq__inner" :class="{ 'tenant-container': cards && !embedded }">
      <header class="kc-faq__heading" :class="{ 'group-data-[enhanced=true]/block-tabs:sr-only': embedded }">
        <h2 v-if="embedded" class="text-lg font-semibold">{{ heading }}</h2>
        <template v-else-if="isPlatform">
          <p v-if="eyebrow" class="kc-faq__eyebrow">{{ eyebrow }}</p>
          <h2>{{ heading }}</h2>
        </template>
        <TenantSectionHeading v-else :title="heading" accent="questions" :eyebrow="eyebrow" />
      </header>
      <p v-if="!items.length" class="text-sm text-muted">{{ $t('site.qa_page.no_questions_title') }}</p>
      <ul v-else-if="cards" class="kc-faq__columns" role="list">
        <li v-for="(column, columnIndex) in columns" :key="columnIndex">
          <ul class="kc-faq__column" role="list">
            <li v-for="item in column" :key="item.id">
              <article class="kc-faq__card">
                <h3 class="tenant-display">{{ item.question }}</h3>
                <TenantPageMarkdown v-if="item.answer" :content="item.answer" class="kc-faq__card-answer prose prose-sm max-w-none" />
              </article>
            </li>
          </ul>
        </li>
      </ul>
      <div v-else class="kc-faq__questions">
        <details v-for="item in items" :key="item.id" :name="accordionName" class="kc-faq__item">
          <summary>
            <span>{{ item.question }}</span>
            <UIcon name="i-lucide-chevron-down" class="kc-faq__chevron" aria-hidden="true" />
          </summary>
          <TenantPageMarkdown v-if="item.answer" :content="item.answer" class="kc-faq__answer prose max-w-none" />
        </details>
      </div>
    </div>
    <TenantBlockBackground :block="block" />
  </section>
</template>

<script setup lang="ts">
import type { PublicTenantPage } from '~/server/utils/public-tenant-pages'
import type { TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockText, blockTextOrNull, blockRecords } from '~/utils/tenant-page-block-data'

const props = defineProps<{ block: TenantPageBlock; page: PublicTenantPage; embedded?: boolean }>()
const { organization } = useTenantOrganization()

const isPlatform = computed(() => organization.site.slug === 'platform')
const accordionName = useId()
const eyebrow = computed(() => blockTextOrNull(props.block.data.label))
const items = computed(() => blockRecords(props.block.data.items).map((item, index) => ({
  id: blockText(item.id) || `faq-${index}`,
  question: blockText(item.title) || blockText(item.question),
  answer: blockTextOrNull(item.description) ?? blockTextOrNull(item.answer),
})).filter(item => item.question))
const heading = computed(() => blockText(props.block.data.title) || 'Frequently asked questions')
const cards = computed(() => props.block.data.layout === 'cards')
// Cards fill three columns top to bottom, so the questions read in order down each column.
const columns = computed(() => {
  const size = Math.ceil(items.value.length / 3)
  return Array.from({ length: 3 }, (_, index) => items.value.slice(index * size, (index + 1) * size)).filter(column => column.length)
})
</script>

<style scoped>
.kc-faq { position: relative; isolation: isolate; overflow: hidden; padding: clamp(4rem, 7vw, 7rem) 1.5rem; color: var(--ui-text-highlighted); }
.kc-faq__inner { position: relative; z-index: 1; max-width: 58rem; margin-inline: auto; }
.kc-faq__heading { margin-bottom: clamp(2rem, 4vw, 3rem); }
.kc-faq--platform h2 { margin: 0; font-size: clamp(2.25rem, 4vw, 3.5rem); font-weight: 400; line-height: 1.08; letter-spacing: -.045em; }
.kc-faq__eyebrow { margin: 0 0 1rem; color: var(--ui-primary); font-size: .75rem; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
.kc-faq__item { border-bottom: 1px solid var(--ui-border); }
.kc-faq__item:first-child { border-top: 1px solid var(--ui-border); }
.kc-faq summary { display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; min-height: 4.5rem; padding: 1.25rem 0; font-size: 1rem; font-weight: 600; line-height: 1.5; list-style: none; cursor: pointer; }
.kc-faq summary::-webkit-details-marker { display: none; }
.kc-faq summary:focus-visible { outline: 2px solid var(--ui-primary); outline-offset: 5px; border-radius: .25rem; }
.kc-faq__chevron { flex-shrink: 0; width: 1.25rem; height: 1.25rem; transition: transform 200ms ease; }
.kc-faq__item[open] .kc-faq__chevron { transform: rotate(180deg); }
.kc-faq__answer { max-width: 70ch; padding: 0 2.75rem 1.5rem 0; color: var(--ui-text-muted); font-size: 1rem; line-height: 1.75; }
.kc-faq__answer :deep(:first-child) { margin-top: 0; }
.kc-faq__answer :deep(:last-child) { margin-bottom: 0; }
.kc-faq__answer :deep(a) { color: var(--ui-primary); text-underline-offset: .2em; }
.kc-faq--tenant { background: var(--tenant-band); }
.kc-faq--cards { padding-inline: 0; }
.kc-faq--cards .kc-faq__inner { max-width: 80rem; }
.kc-faq__columns, .kc-faq__column { display: grid; gap: 2rem; margin: 0; padding: 0; list-style: none; }
.kc-faq__columns { align-items: start; }
@media (min-width: 1024px) { .kc-faq__columns { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.kc-faq__card { border-radius: 1rem; background: var(--ui-bg-elevated); padding: 1.5rem; box-shadow: 0 20px 25px -5px rgb(15 23 42 / .1), 0 8px 10px -6px rgb(15 23 42 / .1); }
.kc-faq__card h3 { margin: 0; font-size: 1.125rem; font-weight: 700; line-height: 1.75rem; color: var(--ui-text-highlighted); }
.kc-faq__card-answer { margin-top: 1rem; border-left: 2px solid var(--tenant-accent-strong, var(--ui-primary)); padding-left: 1.5rem; color: var(--ui-text-highlighted); font-size: .875rem; }
.kc-faq__card-answer :deep(p), .kc-faq__card-answer :deep(ul) { margin-block: .25rem; }
.kc-faq--pricing { background: #f9f8f4; --ui-text-highlighted: #252b43; --ui-text-muted: #646878; --ui-border: #d6d8de; }
.kc-faq.kc-faq--embedded { background: transparent; padding: 0 0 1rem; }
.kc-faq--embedded .kc-faq__heading { margin-bottom: 1rem; }
.kc-faq--embedded .kc-faq__columns { grid-template-columns: 1fr; }
.kc-faq--embedded summary { min-height: 0; padding: 1rem 0; font-size: .875rem; }
@media (max-width: 640px) {
  .kc-faq { padding-inline: 1.25rem; }
  .kc-faq summary { gap: 1rem; }
  .kc-faq__answer { padding-right: 0; }
}
@media (prefers-reduced-motion: reduce) { .kc-faq__chevron { transition: none; } }
</style>
