<template>
  <DashboardLeafPanel
    id="organization-navigation"
    title="Navigation"
    lead="The links in your website's header and footer. Anything left automatic follows your pages."
    :saving="saving"
    :disabled="!changed"
    :error="error ?? editor.editorError.value ?? ''"
    @cancel="reset"
    @save="save"
  >
    <div class="space-y-10">
      <section class="space-y-4">
        <h3 class="text-base font-semibold text-highlighted">Header links</h3>
        <template v-if="draft.header">
          <div v-for="(item, index) in draft.header" :key="item.key" class="space-y-3 rounded-2xl border border-default p-4">
            <div class="flex items-center gap-2">
              <UInput v-model="item.label" :placeholder="item.group ? 'Dropdown name' : labelPlaceholder(item)" :aria-label="item.group ? 'Dropdown name' : 'Link text'" class="min-w-0 flex-1" />
              <component :is="moveButtons(index, draft.header.length, direction => move(draft.header!, index, direction), () => draft.header!.splice(index, 1))" />
            </div>
            <template v-if="item.group">
              <div v-for="(child, childIndex) in item.children" :key="child.key" class="space-y-2 border-l border-default pl-4">
                <div class="flex items-center gap-2">
                  <UInput v-model="child.label" :placeholder="labelPlaceholder(child)" aria-label="Link text" class="min-w-0 flex-1" />
                  <component :is="moveButtons(childIndex, item.children.length, direction => move(item.children, childIndex, direction), () => item.children.splice(childIndex, 1))" />
                </div>
                <component :is="linkTarget(child)" />
              </div>
              <UButton label="Add a link to this dropdown" icon="i-lucide-plus" color="neutral" variant="ghost" size="sm" :disabled="item.children.length >= LIMITS.children" @click="item.children.push(newLink())" />
            </template>
            <component :is="linkTarget(item)" v-else />
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton label="Add link" icon="i-lucide-plus" color="neutral" variant="soft" :disabled="draft.header.length >= LIMITS.header" @click="draft.header.push(newLink())" />
            <UButton label="Add dropdown" icon="i-lucide-chevron-down" color="neutral" variant="soft" :disabled="draft.header.length >= LIMITS.header" @click="draft.header.push({ key: key(), group: true, label: '', children: [newLink()] })" />
            <UButton label="Use automatic links" color="neutral" variant="ghost" @click="draft.header = null" />
          </div>
        </template>
        <component :is="automaticRow('Your catalog, your main pages, Blog and Contact.', 'Choose links', () => { draft.header = [] })" v-else />
      </section>

      <section class="space-y-4">
        <h3 class="text-base font-semibold text-highlighted">Header button</h3>
        <template v-if="draft.action">
          <UInput v-model="draft.action.label" placeholder="Contact us" aria-label="Button text" class="w-full" />
          <component :is="linkTarget(draft.action)" />
          <UButton label="Use automatic button" color="neutral" variant="ghost" @click="draft.action = null" />
        </template>
        <component :is="automaticRow('Your booking, reservation or consultation button.', 'Set a button', () => { draft.action = newLink() })" v-else />
      </section>

      <section class="space-y-4">
        <h3 class="text-base font-semibold text-highlighted">Footer columns</h3>
        <template v-if="draft.columns">
          <div v-for="(column, index) in draft.columns" :key="column.key" class="space-y-3 rounded-2xl border border-default p-4">
            <div class="flex items-center gap-2">
              <UInput v-model="column.title" placeholder="Column title" aria-label="Column title" class="min-w-0 flex-1" />
              <component :is="moveButtons(index, draft.columns.length, direction => move(draft.columns!, index, direction), () => draft.columns!.splice(index, 1))" />
            </div>
            <div v-for="(link, linkIndex) in column.links" :key="link.key" class="space-y-2 border-l border-default pl-4">
              <div class="flex items-center gap-2">
                <UInput v-model="link.label" :placeholder="labelPlaceholder(link)" aria-label="Link text" class="min-w-0 flex-1" />
                <component :is="moveButtons(linkIndex, column.links.length, direction => move(column.links, linkIndex, direction), () => column.links.splice(linkIndex, 1))" />
              </div>
              <component :is="linkTarget(link)" />
            </div>
            <UButton label="Add a link to this column" icon="i-lucide-plus" color="neutral" variant="ghost" size="sm" :disabled="column.links.length >= LIMITS.links" @click="column.links.push(newLink())" />
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton label="Add column" icon="i-lucide-plus" color="neutral" variant="soft" :disabled="draft.columns.length >= LIMITS.columns" @click="draft.columns.push({ key: key(), title: '', links: [newLink()] })" />
            <UButton label="Use automatic columns" color="neutral" variant="ghost" @click="draft.columns = null" />
          </div>
        </template>
        <component :is="automaticRow('Your offerings, pages and contact details. Privacy and terms are always listed.', 'Choose columns', () => { draft.columns = [] })" v-else />
      </section>
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { h, type Component } from 'vue'
import { UButton as NuxtButton, UInput as NuxtInput, USelect as NuxtSelect } from '#components'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'
import { getErrorMessage } from '~/utils/errors'
import type { StoredNavigationLink, StoredSiteNavigation } from '~/utils/site-navigation'

definePageMeta({ layout: 'dashboard' })

const LIMITS = { header: 8, children: 12, columns: 4, links: 12 }

interface DraftLink { key: string, label: string, kind: 'page_id' | 'path' | 'url', value: string }
type DraftItem = (DraftLink & { group?: false }) | { key: string, group: true, label: string, children: DraftLink[] }
interface Draft { header: DraftItem[] | null, action: DraftLink | null, columns: Array<{ key: string, title: string, links: DraftLink[] }> | null }

const editor = inject(organizationSettingsEditorKey)!
const pages = computed(() => editor.pages.value.map(page => ({ label: `${page.title} (${page.path})`, value: page.page_id, title: page.title })))
const saving = ref(false)
const error = ref<string | null>(null)

let counter = 0
const key = () => `n${++counter}`
const newLink = (): DraftLink => ({ key: key(), label: '', kind: 'page_id', value: '' })
function fromStored(link: StoredNavigationLink): DraftLink {
  const [kind, value] = Object.entries(link.target)[0] as [DraftLink['kind'], string]
  return { key: key(), label: link.label ?? '', kind, value }
}
function toStored(link: DraftLink): StoredNavigationLink {
  const target = { [link.kind]: link.value.trim() } as StoredNavigationLink['target']
  return link.label.trim() ? { label: link.label.trim(), target } : { target }
}
function draftOf(stored: StoredSiteNavigation | null): Draft {
  return {
    header: stored?.header?.map(item => 'children' in item
      ? { key: key(), group: true as const, label: item.label, children: item.children.map(fromStored) }
      : fromStored(item)) ?? null,
    action: stored?.header_action ? fromStored(stored.header_action) : null,
    columns: stored?.footer_columns?.map(column => ({ key: key(), title: column.title, links: column.links.map(fromStored) })) ?? null,
  }
}
function storedOf(value: Draft): StoredSiteNavigation | null {
  const stored: StoredSiteNavigation = {
    header: value.header?.map(item => item.group ? { label: item.label.trim(), children: item.children.map(toStored) } : toStored(item)) ?? null,
    header_action: value.action ? toStored(value.action) as StoredSiteNavigation['header_action'] : null,
    footer_columns: value.columns?.map(column => ({ title: column.title.trim(), links: column.links.map(toStored) })) ?? null,
  }
  return stored.header || stored.header_action || stored.footer_columns ? stored : null
}

const draft = ref<Draft>(draftOf(editor.navigation.value))
watch(editor.navigation, value => { draft.value = draftOf(value) })
const changed = computed(() => JSON.stringify(storedOf(draft.value)) !== JSON.stringify(editor.navigation.value))

function labelPlaceholder(link: DraftLink) {
  if (link.kind === 'page_id') return pages.value.find(page => page.value === link.value)?.title ?? 'Link text'
  return 'Link text'
}
function move<T>(list: T[], index: number, direction: -1 | 1) {
  const to = index + direction
  if (to < 0 || to >= list.length) return
  ;[list[index], list[to]] = [list[to]!, list[index]!]
}
function reset() {
  draft.value = draftOf(editor.navigation.value)
  error.value = null
}
async function save() {
  saving.value = true
  error.value = null
  try { await editor.saveNavigation(storedOf(draft.value)) } catch (caught) { error.value = getErrorMessage(caught, 'The navigation could not be saved') } finally { saving.value = false }
}

// Nuxt UI's generic inputs, named as plain components for h().
const USelect = NuxtSelect as Component
const UInput = NuxtInput as Component
const UButton = NuxtButton as Component
const KINDS = [{ label: 'A page', value: 'page_id' }, { label: 'A path on this site', value: 'path' }, { label: 'Another website', value: 'url' }]
// Where a link goes: one of the site's pages, a path such as /blog, or another website.
function linkTarget(link: DraftLink) {
  return h('div', { class: 'grid gap-2 sm:grid-cols-[12rem_1fr]' }, [
    h(USelect, { 'modelValue': link.kind, 'items': KINDS, 'aria-label': 'Link to', 'onUpdate:modelValue': (value: DraftLink['kind']) => { link.kind = value; link.value = '' } }),
    link.kind === 'page_id'
      ? h(USelect, { 'modelValue': link.value, 'items': pages.value, 'placeholder': 'Choose a page', 'aria-label': 'Page', 'onUpdate:modelValue': (value: string) => { link.value = value } })
      : h(UInput, { 'modelValue': link.value, 'placeholder': link.kind === 'path' ? '/blog' : 'https://', 'aria-label': link.kind === 'path' ? 'Path' : 'Address', 'onUpdate:modelValue': (value: string) => { link.value = value } }),
  ])
}
function moveButtons(index: number, count: number, onMove: (direction: -1 | 1) => void, onRemove: () => void) {
  return h('div', { class: 'flex shrink-0 items-center' }, [
    h(UButton, { 'icon': 'i-lucide-arrow-up', 'color': 'neutral', 'variant': 'ghost', 'square': true, 'aria-label': 'Move up', 'disabled': index === 0, 'onClick': () => onMove(-1) }),
    h(UButton, { 'icon': 'i-lucide-arrow-down', 'color': 'neutral', 'variant': 'ghost', 'square': true, 'aria-label': 'Move down', 'disabled': index === count - 1, 'onClick': () => onMove(1) }),
    h(UButton, { 'icon': 'i-lucide-trash-2', 'color': 'neutral', 'variant': 'ghost', 'square': true, 'aria-label': 'Remove', 'onClick': onRemove }),
  ])
}
function automaticRow(text: string, action: string, onChoose: () => void) {
  return h('div', { class: 'flex items-center justify-between gap-4 rounded-2xl bg-muted p-4' }, [
    h('div', [h('p', { class: 'font-medium text-highlighted' }, 'Automatic'), h('p', { class: 'text-sm text-muted' }, text)]),
    h(UButton, { label: action, color: 'neutral', variant: 'soft', onClick: onChoose }),
  ])
}
</script>
