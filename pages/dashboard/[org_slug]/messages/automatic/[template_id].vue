<template>
  <DashboardLayoutPage v-if="route.query.view === 'screen'" id="automatic-message-detail" :reference="reader" />
  <ClientOnly v-else><ExpoDashboardHost screen="form" :document-path="form.endpoint" /></ClientOnly>
</template>
<script setup lang="ts">
import DashboardLayoutPage from '~/components/dashboard/DashboardLayoutPage.vue'
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import { automaticMessageFormReference, automaticMessageReader } from '~/shared/inbox-screen'
const route = useRoute()
const slug = computed(() => String(route.params.org_slug))
const templateId = computed(() => String(route.params.template_id))
const reader = computed(() => automaticMessageReader(slug.value, templateId.value).document)
const productId = computed(() => typeof route.query.product_id === 'string' ? route.query.product_id : undefined)
const form = computed(() => automaticMessageFormReference(slug.value, templateId.value, productId.value))
const refreshKey = useState<number>('automatic-messages-refresh', () => 0)
onBeforeUnmount(() => { refreshKey.value++ })
definePageMeta({ layout: 'dashboard', key: route => `automatic-message:${route.params.org_slug}:${route.params.template_id}` })
</script>
