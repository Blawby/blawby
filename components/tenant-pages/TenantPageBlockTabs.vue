<template>
  <TabsRoot v-model="selected" :unmount-on-hide="false" class="group/block-tabs min-w-0" :data-enhanced="enhanced">
    <TabsList v-show="enhanced" :aria-label="label" class="flex gap-x-4 border-b border-default sm:gap-x-8">
      <TabsTrigger
        v-for="block in blocks"
        :key="block.id"
        :value="block.id"
        class="-mb-px cursor-pointer border-b-2 border-transparent py-5 text-start text-sm font-medium text-muted hover:text-highlighted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary data-[state=active]:border-primary data-[state=active]:text-primary"
      >
        {{ blockText(block.data.title) || blockText(block.data.text) || blockDefinition(block.type, locale).label }}
      </TabsTrigger>
    </TabsList>
    <TabsContent
      v-for="block in blocks"
      v-show="!enhanced || selected === block.id"
      :key="block.id"
      :value="block.id"
      force-mount
      class="mt-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <slot :block="block" />
    </TabsContent>
  </TabsRoot>
</template>

<script setup lang="ts">
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { blockDefinition, type TenantPageBlock } from '~/utils/tenant-page-blocks'
import { blockText } from '~/utils/tenant-page-block-data'

const props = defineProps<{ blocks: TenantPageBlock[]; label: string }>()
const { locale } = useI18n()
const choice = ref<string | number>()
const selected = computed({
  get: () => props.blocks.find(block => block.id === choice.value)?.id ?? props.blocks[0]?.id,
  set: value => { choice.value = value },
})
const enhanced = ref(false)
onMounted(() => { enhanced.value = true })
</script>
