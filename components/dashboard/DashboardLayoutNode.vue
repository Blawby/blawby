<template>
  <template v-if="visible">
    <DashboardLayoutRowActions v-if="contextMenu && !insideRow" :options="contextMenu.options!" @action="emit('action', $event)">
      <DashboardLayoutNode :node="node" :styles="styles" :runtime="runtime" inside-row @action="emit('action', $event)" />
    </DashboardLayoutRowActions>

    <USwitch v-else-if="node.kind === 'toggle' && node.binding === 'suggested_replies'" :label="node.text" :aria-label="node.accessibility_label"
      :style="style" :model-value="suggestions" @update:model-value="suggestions = $event" />

    <input v-else-if="node.kind === 'search'" class="document-node" type="search" :style="style"
      :value="node.text" :aria-label="node.accessibility_label" :placeholder="node.accessibility_label" autofocus
      @input="search(($event.target as HTMLInputElement).value)" @keydown.enter="search(($event.target as HTMLInputElement).value, true)">

    <template v-else-if="node.binding === 'device_actions'">
      <button v-for="entry in runtime?.device_actions" :key="entry.kind"
        class="document-node document-action" type="button" :data-testid="test.id" :style="style"
        :disabled="entry.disabled" :aria-busy="entry.loading || undefined" @click="entry.perform">
        <UIcon v-if="entry.loading" name="i-lucide-loader-circle" class="animate-spin" aria-hidden="true" />
        {{ entry.label }}
      </button>
    </template>

    <UDropdownMenu v-else-if="node.kind === 'menu'" :items="menuItems" :content="{ align: 'end' }">
      <button class="document-node document-action" type="button" :data-testid="test.id" :style="style" :aria-label="node.accessibility_label">
        <UIcon v-if="node.icon" :name="node.icon" aria-hidden="true" />
        {{ node.text }}
        <DashboardLayoutNode v-for="child in node.children" :key="child.id" :node="child" :styles="styles" :runtime="runtime" @action="emit('action', $event)" />
      </button>
    </UDropdownMenu>

    <img v-else-if="node.kind === 'image'" class="document-node document-image" :data-testid="test.id"
      :src="node.url" :alt="node.accessibility_label ?? ''" decoding="async" :style="style">

    <iframe v-else-if="node.kind === 'preview'" class="document-node" :data-testid="test.id" :style="style"
      :src="node.url" :title="node.accessibility_label ?? node.text" referrerpolicy="no-referrer" loading="lazy" />

    <div v-else-if="node.role === 'listitem' && node.action?.kind === 'route'" role="listitem">
      <DashboardLayoutNode :node="{ ...node, role: undefined }" :styles="styles" :runtime="runtime" @action="emit('action', $event)" />
    </div>

    <component v-else :is="element" class="document-node" :class="{ 'document-action': node.action }" :style="style"
      v-bind="attributes" @click="perform" @keydown="handleTabKeys">
      <UIcon v-if="node.kind === 'icon' && node.icon" :name="node.icon" class="document-icon" :aria-hidden="node.accessibility_label ? undefined : true" />
      <template v-else>{{ content }}</template>
      <DashboardLayoutNode v-for="child in node.children" :key="child.id" :node="child" :styles="styles" :runtime="runtime" @action="emit('action', $event)" />
    </component>
  </template>
</template>

<script lang="ts">
import type { DeviceNotificationAction } from '~/shared/device-notifications'

export interface DashboardLayoutRuntime {
  device_offer: boolean
  device_detail?: string
  device_error?: string | null
  device_actions: Array<{ kind: DeviceNotificationAction; label: string; disabled: boolean; loading: boolean; perform: () => void | Promise<void> }>
  pending_submit?: string | null
}
</script>

<script setup lang="ts">
import DashboardLayoutRowActions from './DashboardLayoutRowActions.vue'
import { useSuggestedReplies } from '~/lib/components/workspace/messages/guest-messaging-client'
import { useMediaQuery } from '@vueuse/core'
import type { CSSProperties } from 'vue'
import type { DashboardLayout, DashboardLayoutAction, DashboardLayoutNode } from '~/shared/dashboard-layout'

const props = defineProps<{ node: DashboardLayoutNode; styles: DashboardLayout['styles']; runtime?: DashboardLayoutRuntime; insideRow?: boolean }>()
const emit = defineEmits<{ action: [action: DashboardLayoutAction] }>()
const router = useRouter()
const suggestions = props.node.kind === 'toggle' && props.node.binding === 'suggested_replies'
  ? useSuggestedReplies(useDashboardOrganizationId()) : ref(false)
const NuxtLink = resolveComponent('NuxtLink')

const contextMenu = computed(() => props.node.role === 'listitem' ? props.node.children?.find(child => child.kind === 'menu' && child.options?.length) : undefined)
let searchTimer: ReturnType<typeof setTimeout> | undefined
onScopeDispose(() => clearTimeout(searchTimer))
function search(value: string, immediate = false) {
  clearTimeout(searchTimer)
  const { action, input_key: key } = props.node
  if (action?.kind !== 'route' || !key) throw new Error('Missing search action')
  const target = router.resolve(action.to)
  const field = key
  function navigate() {
    const query = { ...target.query, [field]: value.trim() || undefined }
    void router.replace({ path: target.path, query })
  }
  if (immediate) navigate()
  else searchTimer = setTimeout(navigate, 250)
}
const visible = computed(() => !props.node.condition || Boolean(props.runtime?.[props.node.condition]))
const content = computed(() => props.node.binding === 'device_detail' || props.node.binding === 'device_error'
  ? props.runtime?.[props.node.binding]
  : props.node.text)
const test = computed(() => {
  const { id } = props.node
  const separator = id.indexOf(':')
  return separator === -1 ? { id } : { id: id.slice(0, separator), itemId: id.slice(separator + 1) }
})
const element = computed(() => {
  const node = props.node
  if (node.action?.kind === 'route' && node.action.presentation !== 'dialog') return NuxtLink
  if (node.action) return 'button'
  if (node.role === 'heading') return 'h2'
  if (node.kind === 'divider') return 'hr'
  if (node.kind === 'text') return 'span'
  return 'div'
})
const busy = computed(() => props.node.action?.kind === 'submit' && props.runtime?.pending_submit === props.node.action.endpoint)
const attributes = computed(() => {
  const node = props.node
  const action = node.action
  const isLink = action?.kind === 'route' && action.presentation !== 'dialog'
  return {
    'data-testid': test.value.id, 'data-item-id': test.value.id === 'today-item' ? test.value.itemId : undefined,
    'data-thread-row': action?.kind === 'route' ? action.query?.conversation_id : undefined, role: node.role === 'heading' ? undefined : node.role,
    'aria-label': node.accessibility_label, 'aria-selected': node.role === 'tab' ? node.selected : undefined,
    'aria-haspopup': action?.kind === 'route' && action.presentation === 'dialog' ? 'dialog' : undefined,
    'aria-busy': busy.value || undefined, tabindex: node.role === 'tab' ? (node.selected ? 0 : -1) : undefined,
    ...(isLink ? { to: routeTo(action), replace: action.replace, target: action.presentation === 'external' ? '_blank' : undefined } : {}),
    ...(element.value === 'button' ? { type: 'button', disabled: Boolean(action?.kind === 'submit' && props.runtime?.pending_submit) } : {}),
  }
})
const menuItems = computed(() => props.node.options?.map(option => {
  const action = option.action
  return {
    label: option.label, icon: option.icon,
    ...(action.kind !== 'route' || action.presentation === 'dialog' ? { onSelect: () => emit('action', action) }
      : { to: routeTo(action), replace: action.replace, target: action.presentation === 'external' ? '_blank' : undefined }),
  }
}))
function routeTo(action: Extract<DashboardLayoutAction, { kind: 'route' }>) {
  if (!action.draft) return action.to
  const { path, query, hash } = router.resolve(action.to)
  return { path, query, hash, state: { draft: action.draft } }
}
function perform(event: MouseEvent) {
  if (event.defaultPrevented || element.value !== 'button' || !props.node.action) return
  event.stopPropagation()
  emit('action', props.node.action)
}
function handleTabKeys(event: KeyboardEvent) {
  if (props.node.role !== 'tablist' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const tabs = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')]
  const index = tabs.indexOf(event.target as HTMLElement)
  if (index === -1) return
  event.preventDefault()
  const direction = event.key === 'ArrowLeft' ? -1 : 1
  const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(index + direction + tabs.length) % tabs.length]
  next?.click()
  next?.focus()
}

const metrics = computed(() => props.node.style ? props.styles[props.node.style] : undefined)
const pixels = (value?: number) => value === undefined ? undefined : `${value}px`
const narrow = props.node.kind === 'grid' ? useMediaQuery(computed(() => `(width < ${metrics.value?.single_column_below ?? 0}px)`)) : ref(false)
const palette = {
  background: 'var(--ui-bg)', card: 'var(--ui-bg-elevated)', text: 'var(--ui-text-highlighted)',
  secondary: 'var(--ui-text-muted)', border: 'var(--ui-border)', accent: 'var(--ui-primary)', error: 'var(--ui-error)',
}
const style = computed<CSSProperties>(() => {
  const layout = metrics.value
  if (!layout) return {}
  const kind = props.node.kind
  const min = pixels(layout.min_column_width) ?? '0px'
  const max = pixels(layout.max_column_width) ?? '1fr'
  return {
    display: kind === 'grid' ? 'grid' : ['row', 'column', 'menu', 'icon'].includes(kind) ? 'flex' : undefined,
    flexDirection: kind === 'column' ? 'column' : undefined,
    alignItems: layout.align,
    justifyContent: layout.justify === 'between' ? 'space-between' : layout.justify,
    flex: layout.grow ? '1' : undefined, flexWrap: layout.wrap ? 'wrap' : undefined,
    gap: pixels(layout.gap), paddingInline: pixels(layout.padding_x), paddingBlock: pixels(layout.padding_y),
    width: layout.fill_width ? '100%' : pixels(layout.width), height: pixels(layout.height), minHeight: pixels(layout.min_height),
    maxWidth: pixels(layout.max_width), borderRadius: pixels(layout.radius), borderWidth: pixels(layout.border_width),
    borderColor: layout.border_color ? palette[layout.border_color] : undefined,
    backgroundColor: layout.background ? palette[layout.background] : undefined,
    color: layout.foreground ? palette[layout.foreground] : undefined,
    boxShadow: layout.shadow ? `0 ${layout.shadow.offset_y}px ${layout.shadow.blur}px rgb(0 0 0 / ${layout.shadow.opacity})` : undefined,
    fontFamily: layout.font_family ? `"${layout.font_family}", var(--font-sans)` : undefined,
    fontSize: pixels(layout.font_size), fontWeight: layout.font_weight, lineHeight: pixels(layout.line_height),
    textAlign: layout.text_align, aspectRatio: layout.image_ratio, objectFit: layout.image_fit,
    gridTemplateColumns: kind === 'grid' ? (narrow.value ? 'minmax(0, 1fr)' : `repeat(auto-fill, minmax(min(100%, ${min}), ${max}))`) : undefined,
  }
})
</script>

<style scoped>
.document-node { min-width: 0; box-sizing: border-box; }
.document-action { display: inline-flex; align-items: center; justify-content: center; gap: .35em; cursor: pointer; }
.document-action:disabled { opacity: .6; cursor: default; }
.document-action:focus-visible { outline: 2px solid var(--ui-primary); outline-offset: 2px; }
.document-image { display: block; flex-shrink: 0; }
.document-icon { flex-shrink: 0; width: 100%; height: 100%; }
</style>
