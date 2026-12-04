<template>
  <DashboardIndexPanel id="product-checkout-instructions" :title="$t('cms.checkout_instructions')" :lead="$t('cms.explain_what_s_essential_for_guests_to_do_before_they_leave')" column="leaf" :paired-size="63">
    <template v-if="level.child.value" #leading>
      <DashboardNavbarLeading :to="overviewPath" :disabled="p.saving.value" />
    </template>
    <UAlert v-if="p.arrivalError.value || p.saveError.value" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="p.arrivalError.value || p.saveError.value || ''" />
    <template v-if="p.arrivalDraft.value && !p.arrivalError.value">
      <DashboardListEditor
        v-if="instructions.length || editing"
        :editing="editing"
        :items="instructions"
        :title="$t('cms.checkout_instructions')"
        :empty-title="$t('cms.no_checkout_instructions_added_yet_6ad9f6')"
        empty-illustration="/images/empty-states/tasks.webp"
        :add-label="$t('cms.add_instructions')"
        :add-to="p.sectionPath('checkout-instructions/add')"
        :addable="!editing && instructions.length < taskCount"
        :disabled="p.saving.value"
        :read-only="!p.arrivalManage.value"
        class="[&_ul]:border-0 [&_ul]:divide-y-0 [&_li]:py-6"
        @update:editing="setEditing"
        @remove="remove"
      >
        <template v-if="editing" #actions><UButton :label="$t('cms.cancel')" color="neutral" variant="soft" :disabled="p.saving.value" @click="cancelEditing" /></template>
        <template #item="{ item }">
          <div class="flex gap-5">
            <UIcon v-if="!editing" :name="item.icon" class="mt-0.5 size-7 shrink-0 text-highlighted" aria-hidden="true" />
            <div><p class="text-base font-medium text-highlighted">{{ item.title }}</p><p v-if="item.summary" class="mt-2 whitespace-pre-line break-words text-base text-muted">{{ item.summary }}</p></div>
          </div>
        </template>
      </DashboardListEditor>
      <DashboardEmptyState v-else illustration="/images/empty-states/tasks.webp" :title="$t('cms.no_checkout_instructions_added_yet')">
        <template v-if="p.arrivalManage.value" #actions><UButton :to="p.sectionPath('checkout-instructions/add')" :label="$t('cms.add_instructions')" icon="i-lucide-plus" color="neutral" variant="outline" /></template>
      </DashboardEmptyState>
    </template>
  </DashboardIndexPanel>
</template>

<script setup lang="ts">
import DashboardListEditor from '~/components/dashboard/DashboardListEditor.vue'
import { productEditorKey } from '~/components/dashboard/ProductEditorPage.vue'
import { stayCheckoutTasks, type StayCheckoutTask } from '~/shared/stay-listing'
const { locale: registryLocale } = useI18n()


definePageMeta({ layout: 'dashboard' })
const p = inject(productEditorKey)!
const level = useRouteLevel()
const route = useRoute()
const router = useRouter()
const editing = ref(false)
const taskCount = computed(() => (Object.keys(stayCheckoutTasks(registryLocale.value)).length))
const overviewPath = computed(() => router.resolve({ path: level.path.value, query: route.query }).fullPath)
const instructions = computed(() => p.arrivalDraft.value?.checkout_instructions.map(instruction => ({ id: instruction.task, title: stayCheckoutTasks(registryLocale.value)[instruction.task].label, icon: stayCheckoutTasks(registryLocale.value)[instruction.task].icon, summary: instruction.details, to: editing.value ? undefined : p.sectionPath(`checkout-instructions/${instruction.task}`) })) ?? [])
async function setEditing(value: boolean) {
  if (p.saving.value) return
  if (value) { editing.value = true; return }
  if (p.arrivalChanged(['checkout_instructions'])) await p.saveArrival(['checkout_instructions'], overviewPath.value)
  if (!p.saveError.value) editing.value = false
}
function remove(item: { id: StayCheckoutTask }) {
  if (!p.saving.value && p.arrivalDraft.value) p.arrivalDraft.value.checkout_instructions = p.arrivalDraft.value.checkout_instructions.filter(instruction => instruction.task !== item.id)
}
function cancelEditing() { p.revert(); editing.value = false }
onBeforeRouteLeave(() => p.revert())
</script>
