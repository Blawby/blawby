<template>
  <div class="flex w-full items-center gap-1" :class="collapsed ? 'justify-center' : ''">
    <UDropdownMenu
      v-if="!collapsed"
      :items="menuItems"
      :content="{ align: 'start', collisionPadding: 12 }"
      :ui="{ content: 'w-(--reka-dropdown-menu-trigger-width) min-w-64', itemLeadingAvatar: 'rounded-md' }"
    >
      <UButton
        :avatar="currentAvatar"
        :label="model.current.label"
        color="neutral"
        variant="ghost"
        class="min-w-0 flex-1 data-[state=open]:bg-elevated"
        :ui="{ label: 'truncate text-left', leadingAvatar: 'rounded-md' }"
      />
      <!-- The workspace the shell is in is marked at the row's end. -->
      <template #item-trailing="{ item }">
        <UIcon v-if="item.current" name="i-lucide-check" class="size-5 text-highlighted" :aria-label="$t('cms.current_workspace')" />
      </template>
    </UDropdownMenu>
    <DashboardSidebarCollapseButton />
  </div>
</template>

<script setup lang="ts">
export interface DashboardScopeHeaderPeer {
  /** The organization, so a list can look up what the switcher does not load. */
  id?: string
  label: string
  /** The workspace's mark: an organization's logo, Personal's portrait; its initials otherwise. */
  avatar?: string
  to?: string
  active: boolean
  onSelect?: () => void
}

// This component renders ONLY the current-level switcher (dropdown of peers +
// createAction). It deliberately does NOT render `model.parent` — that's
// consumed by the layout to build a normal nav item instead (see
// layouts/dashboard.vue's parentNavItem()), matching the reviewed reference
// pattern of a back-row sized like every other nav item, not custom chrome
// inside the switcher header. Do not add parent-rendering back here.
export interface DashboardScopeHeaderModel {
  current: { label: string; avatar?: string; avatarFit: 'cover' | 'contain' }
  parent: { label: string; to: string } | null
  peers: DashboardScopeHeaderPeer[]
  createAction?: { label: string; to: string }
}

const props = defineProps<{ model: DashboardScopeHeaderModel; collapsed?: boolean }>()

// Every workspace row carries a picture: its mark, else its initials, never a
// generic glyph (a glyph reads as a person, or as no business at all).
const currentAvatar = computed(() => ({
  src: props.model.current.avatar,
  alt: props.model.current.label,
  ui: props.model.current.avatar && props.model.current.avatarFit === 'contain' ? { image: 'object-contain bg-elevated p-0.5' } : undefined,
}))

interface ScopeMenuItem {
  label: string
  icon?: string
  avatar?: { src?: string; alt: string }
  current?: boolean
  to?: string
  onSelect?: () => void
}

const menuItems = computed(() => {
  const peerItems: ScopeMenuItem[] = props.model.peers.map((peer) => ({
    label: peer.label,
    avatar: { src: peer.avatar, alt: peer.label },
    current: peer.active,
    to: peer.to,
    onSelect: peer.onSelect
  }))
  const groups: ScopeMenuItem[][] = [peerItems]
  if (props.model.createAction) {
    groups.push([{ label: props.model.createAction.label, icon: 'i-lucide-plus', to: props.model.createAction.to }])
  }
  return groups
})
</script>
