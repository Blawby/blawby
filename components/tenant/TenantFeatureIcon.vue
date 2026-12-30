<template>
  <UIcon v-if="icon" :name="icon" />
</template>

<script setup lang="ts">
import { tenantFeatureIcon } from '~/shared/tenant-feature-icons'
const props = defineProps<{ name?: string | null }>()



const icon = computed(() => tenantFeatureIcon(props.name))
</script>
