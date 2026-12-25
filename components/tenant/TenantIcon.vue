<template>
  <svg v-if="solid" viewBox="0 0 24 24" fill="currentColor" :class="{ 'rating-star': name === 'star' }">
    <path v-for="(d, i) in paths" :key="i" :d="d" />
  </svg>
  <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" :class="{ 'rating-star': name === 'star' }">
    <path v-for="(d, i) in paths" :key="i" stroke-linecap="round" stroke-linejoin="round" :d="d" />
  </svg>
</template>

<script lang="ts">
// Inline Lucide 1.2.147 paths (the dashboard's set) for the icons tenant pages need,
// so tenant routes draw them in the SSR HTML without @nuxt/ui's icon runtime.
// Circles and rects are written as paths for this one-element renderer.
const ICONS = {
  'chevron-right': ['m9 18l6-6l-6-6'],
  'chevron-left': ['m15 18l-6-6l6-6'],
  minus: ['M5 12h14'],
  plus: ['M5 12h14m-7-7v14'],
  home: ['M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8', 'M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  moon: ['M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401'],
  sparkles: ['M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4m2-2h-4', 'M2 20a2 2 0 1 0 4 0a2 2 0 1 0 -4 0'],
  clock: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0', 'M12 6v6l4 2'],
  'video-camera': ['m16 13l5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5', 'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-8a2 2 0 0 1 2 -2z'],
  'user-group': ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87', 'M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0'],
  'calendar-days': ['M8 2v3m8-3v3', 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z', 'M3 9h18M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01M16 17h.01'],
  'check-circle': ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0', 'm16 9l-5.5 5.5L8 12'],
  briefcase: ['M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16', 'M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2z'],
  'map-pin': ['M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0', 'M9 10a3 3 0 1 0 6 0a3 3 0 1 0 -6 0'],
  'arrow-top-right-on-square': ['M15 3h6v6m-11 5L21 3m-3 10v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  'arrow-path': ['M3 12a9 9 0 0 1 9-9a9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5m5 4a9 9 0 0 1-9 9a9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
  'chat-bubble-left-ellipsis': ['M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092a10 10 0 1 0-4.777-4.719M8 12h.01M12 12h.01M16 12h.01'],
  // Drawn filled: a contact button's mark.
  envelope: [
    'M1.5 8.67v8.58a3 3 0 0 0 3 3h15a3 3 0 0 0 3-3V8.67l-8.928 5.493a3 3 0 0 1-3.144 0L1.5 8.67Z',
    'M22.5 6.908V6.75a3 3 0 0 0-3-3h-15a3 3 0 0 0-3 3v.158l9.714 5.978a1.5 1.5 0 0 0 1.572 0L22.5 6.908Z',
  ],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  'arrow-right-left': ['m16 3l4 4l-4 4m4-4H4m4 14l-4-4l4-4m-4 4h16'],
  'chevron-up': ['m18 15l-6-6l-6 6'],
  'chevron-down': ['m6 9l6 6l6-6'],
  'magnifying-glass': ['m21 21l-4.34-4.34', 'M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0'],
  'shopping-bag': ['M16 10a4 4 0 0 1-8 0M3.103 6.034h17.794', 'M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z'],
  'chat-bubble-bottom-center-text': ['M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2zM7 11h10M7 15h6M7 7h8'],
  banknotes: ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0', 'M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8m4 2V6'],
  'arrow-right': ['M5 12h14m-7-7l7 7l-7 7'],
  newspaper: ['M15 18h-5m8-4h-8m-6 8h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-4 0v-9a2 2 0 0 1 2-2h2', 'M11 6h6a1 1 0 0 1 1 1v2a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1v-2a1 1 0 0 1 1 -1z'],
  'question-mark-circle': ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3m.08 4h.01'],
  'hand-thumb-up': ['M15 5.88L14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88M7 10v12'],
  star: ['M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z'],
  play: ['M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z'],
  'squares-2x2': ['M4 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M15 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z', 'M4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1 -1 1h-5a1 1 0 0 1 -1 -1v-5a1 1 0 0 1 1 -1z'],
  'x-circle': ['M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0', 'm15 9l-6 6m0-6l6 6'],
  share: ['M15 5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'M3 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'M15 19a3 3 0 1 0 6 0a3 3 0 1 0 -6 0', 'm8.59 13.51l6.83 3.98m-.01-10.98l-6.82 3.98'],
  'exclamation-triangle': ['m21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4m0 4h.01'],
} satisfies Record<string, string[]>

export type TenantIconName = keyof typeof ICONS
export type SayaIconName = TenantIconName
</script>

<script setup lang="ts">
const props = withDefaults(defineProps<{ name: TenantIconName; solid?: boolean }>(), {
  solid: false,
})
const paths = computed<string[]>(() => {
  const icon = ICONS[props.name] as string[] | undefined
  if (!icon) throw new Error(`TenantIcon: no icon named "${props.name}"`)
  return icon
})
</script>
