<template>
  <DashboardIndexPanel v-if="index" :id="id" :title="screen?.title ?? ''" :auto-open="screen?.auto_open" :column="column ?? 'reading'">
    <template v-if="screen?.back_to" #leading><DashboardNavbarLeading :to="screen.back_to" /></template>
    <ExpoDashboardHost screen="catalog" :document-path="endpoint" @titled="screen = $event" />
  </DashboardIndexPanel>
  <DashboardLeafPanel v-else ref="panel" :id="id" :title="screen?.title ?? ''" :lead="screen?.lead" :footer="false">
    <ExpoDashboardHost screen="catalog" :document-path="endpoint" @titled="screen = $event" @closed="panel?.close()" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'

/** An account screen: the server's catalog document, rendered by the Expo dashboard inside its Nuxt panel. */
const props = defineProps<{ id: string; index?: boolean; column?: 'reading' | 'record' | 'leaf'; path?: string; endpoint?: string }>()
const route = useRoute()
const screen = ref<{ title: string; lead?: string; auto_open?: string; back_to?: string }>()
const panel = useTemplateRef('panel')
const endpoint = computed(() => props.endpoint ?? '/api/account/screen?' + new URLSearchParams({
  path: props.path ?? route.path,
  ...(props.path === undefined && typeof route.query.calendar_return === 'string' && route.path.startsWith('/dashboard/account/profile/calendar/') ? { calendar_return: route.query.calendar_return } : {}),
}))
</script>
