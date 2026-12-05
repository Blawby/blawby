<template>
  <div class="space-y-10">
    <section v-for="logo in drafts" :key="logo.slot" class="space-y-4" :data-testid="`logo-${logo.slot}`">
      <div>
        <h2 class="text-base font-semibold text-highlighted">{{ logo.title }}</h2>
        <p class="mt-1 text-sm text-muted">{{ logo.hint }}</p>
      </div>
      <MediaPicker :model-value="logo.asset_id" :disabled="saving" :selected-summary="summary(logo)" :organization-id="edit.organization_id" accept="image" :title="logo.picker_title" @update:model-value="value => pick(logo, value)" @change="asset => { if (asset) logo.preview_url = mediaStillUrl(asset) }" />
      <template v-if="logo.preview_url">
        <UFormField :label="edit.labels.shape">
          <div class="flex gap-2" role="radiogroup" :aria-label="fill(edit.labels.shape_of, logo.title)">
            <UButton v-for="shape in SHAPES" :key="shape.value" :label="edit.labels[shape.label]" :icon="shape.icon" color="neutral" :variant="logo.presentation.shape === shape.value ? 'solid' : 'outline'"
              role="radio" :aria-checked="logo.presentation.shape === shape.value" @click="logo.presentation = { ...logo.presentation, shape: shape.value }" />
          </div>
        </UFormField>
        <UFormField v-if="logo.presentation.shape !== 'original'" :label="edit.labels.focus">
          <button type="button" class="relative block w-full max-w-xs overflow-hidden rounded-lg border border-default bg-muted" :aria-label="fill(edit.labels.set_focus, logo.title.toLowerCase())" @click="event => setFocus(logo, event)">
            <img :src="logo.preview_url" alt="" class="block w-full">
            <span class="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ring-2 ring-black/40" :style="{ left: `${logo.presentation.focus.x * 100}%`, top: `${logo.presentation.focus.y * 100}%` }" />
          </button>
        </UFormField>
      </template>
    </section>

    <section v-if="drafts[0]?.preview_url" class="space-y-3">
      <h2 class="text-base font-semibold text-highlighted">{{ edit.labels.preview }}</h2>
      <div v-for="mode in MODES" :key="mode" class="overflow-hidden rounded-lg border border-default" :style="{ background: mode === 'light' ? '#ffffff' : '#0b0b0d' }" :data-testid="`logo-preview-${mode}`">
        <div v-for="width in WIDTHS" :key="width.label" class="flex items-center gap-3 border-b border-default/40 px-4 py-3 last:border-b-0">
          <span class="w-20 shrink-0 text-xs" :class="mode === 'light' ? 'text-zinc-500' : 'text-zinc-400'">{{ edit.labels[width.label] }}</span>
          <span class="flex items-center" :style="{ maxWidth: width.max }">
            <span :class="frameClass(previewFor(mode).presentation)" class="inline-flex">
              <img :src="previewFor(mode).url" alt="" :class="previewFor(mode).presentation.shape === 'original' ? 'h-10 w-auto max-w-40 object-contain' : 'size-full object-cover'"
                :style="previewFor(mode).presentation.shape === 'original' ? undefined : { objectPosition: `${previewFor(mode).presentation.focus.x * 100}% ${previewFor(mode).presentation.focus.y * 100}%` }">
            </span>
          </span>
        </div>
      </div>
    </section>

    <UAlert v-if="failure" color="error" variant="soft" :description="failure" />
    <div class="flex justify-end gap-2">
      <UButton :label="edit.labels.cancel" color="neutral" variant="ghost" :disabled="saving || !dirty" @click="reset" />
      <UButton :label="edit.labels.save" data-testid="logo-save" :loading="saving" :disabled="!dirty" @click="save" />
    </div>
  </div>
</template>

<script setup lang="ts">
import MediaPicker from '~/lib/components/workspace/media/MediaPicker.vue'
import { mediaStillUrl, ORIGINAL_LOGO_PRESENTATION, type LogoPresentation, type LogoShape } from '~/shared/media-placement-contract'
import type { CatalogHead } from '@blawby/dashboard/host'
import { getErrorMessage } from '~/utils/errors'

type LogoEdit = NonNullable<CatalogHead['logo_edit']>
type Draft = LogoEdit['logos'][number]

/**
 * The logo and its dark-background variant: the picked image, its shape and its focus point, saved through the one website settings operation.
 * The media chooser is a Vue editor, so it sits under the catalog screen like the other media editors.
 */
const props = defineProps<{ edit: LogoEdit }>()
const emit = defineEmits<{ saved: [] }>()
const SHAPES: Array<{ value: LogoShape; label: string; icon: string }> = [
  { value: 'original', label: 'whole_logo', icon: 'i-lucide-rectangle-horizontal' },
  { value: 'square', label: 'square', icon: 'i-lucide-square' },
  { value: 'circle', label: 'circle', icon: 'i-lucide-circle' },
]
const MODES = ['light', 'dark'] as const
const WIDTHS = [{ label: 'phone', max: '10rem' }, { label: 'desktop', max: '16rem' }]
const snapshot = (logos: Draft[]): Draft[] => logos.map(logo => ({ ...logo, presentation: { shape: logo.presentation.shape, focus: { x: logo.presentation.focus.x, y: logo.presentation.focus.y } } }))
const drafts = ref<Draft[]>(snapshot(props.edit.logos))
watch(() => props.edit, edit => { drafts.value = snapshot(edit.logos) })
const saving = ref(false)
const failure = ref('')
const dirty = computed(() => JSON.stringify(drafts.value.map(({ asset_id, presentation }) => [asset_id, asset_id ? presentation : null]))
  !== JSON.stringify(props.edit.logos.map(({ asset_id, presentation }) => [asset_id, asset_id ? presentation : null])))
const fill = (template: string | undefined, title: string) => (template ?? '').replace('{title}', title)
const summary = (logo: Draft) => logo.asset_id && logo.preview_url ? { asset_id: logo.asset_id, public_url: logo.preview_url, alt_text: null } : null
function pick(logo: Draft, assetId: string | null) {
  logo.asset_id = assetId
  if (!assetId) logo.preview_url = null
  else logo.presentation = { ...ORIGINAL_LOGO_PRESENTATION, ...logo.presentation }
}
function setFocus(logo: Draft, event: MouseEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const clamp = (n: number) => Math.min(1, Math.max(0, Math.round(n * 100) / 100))
  logo.presentation = { ...logo.presentation, focus: { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) } }
}
// Dark mode shows the dark-ground logo when there is one, as the site does.
function previewFor(mode: 'light' | 'dark'): { url: string; presentation: LogoPresentation } {
  const dark = mode === 'dark' ? drafts.value[1] : undefined
  const chosen = dark?.preview_url ? dark : drafts.value[0]!
  return { url: chosen.preview_url!, presentation: chosen.presentation }
}
const frameClass = (presentation: LogoPresentation) => presentation.shape === 'original' ? '' : ['size-10 overflow-hidden', presentation.shape === 'circle' ? 'rounded-full' : 'rounded-md']
function reset() {
  drafts.value = snapshot(props.edit.logos)
  failure.value = ''
}
async function save() {
  saving.value = true
  failure.value = ''
  try {
    const media = drafts.value.map(logo => ({ asset_id: logo.asset_id, slot: logo.slot, presentation: logo.asset_id ? logo.presentation : null }))
    const response = await applicationFetch(props.edit.path, { method: 'PATCH', body: { media },
      validate: (value): value is { success: true; settings: { media: Array<{ slot: string; asset_id: string }> } } => isRecord(value) && value.success === true && isRecord(value.settings) && Array.isArray(value.settings.media) })
    if (!drafts.value.every(logo => response.settings.media.find(item => item.slot === logo.slot)?.asset_id === (logo.asset_id ?? undefined))) throw new Error('The saved logo could not be verified.')
    emit('saved')
  } catch (cause) {
    failure.value = getErrorMessage(cause, 'The logo could not be saved.')
  } finally {
    saving.value = false
  }
}
</script>
