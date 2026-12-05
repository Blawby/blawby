<template>
 <DashboardLeafPanel :id="`member-${concern}`" :title="title" :lead="lead" :saving="editor.saving.value" :disabled="saveDisabled" :save-label="editor.recovery.value ? control?.labels.retry ?? $t('cms.retry') : control?.save_label" :cancel-label="control?.cancel_label" :error="editor.error.value" @cancel="editor.revert" @save="save">
  <!-- Nothing to edit until the schedule has been read; a failed read is the error above. -->
  <template v-if="editor.loaded.value">
    <BookingTimezoneSelect v-if="concern === 'timezone'" v-model="editor.draft.value.timezone" :options="timezoneOptions" :choices="control?.options" :label="control?.labels.input" :search-label="control?.labels.search" />
    <p v-else-if="day && !editor.record.value?.timezone" class="text-muted">{{ control?.labels.not_set ?? $t('cms.not_set') }}</p>
    <template v-else-if="day">
     <SettingRow :model-value="slots.length > 0" :label="control?.labels.available ?? $t('cms.available')" @update:model-value="setAvailable" />
     <div v-for="(slot,index) in slots" :key="index" class="flex items-end gap-3 py-6">
      <UFormField :label="control?.labels.start ?? $t('cms.starts_at')" class="flex-1"><UInput v-model="slot.start" type="time" class="w-full" /></UFormField>
      <UFormField :label="control?.labels.end ?? $t('cms.ends_at')" class="flex-1"><UInput v-model="slot.end" type="time" class="w-full" /></UFormField>
      <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="control?.labels.remove ?? $t('cms.remove_hours')" @click="remove(slot)" />
     </div>
     <UButton v-if="slots.length" color="neutral" variant="outline" icon="i-lucide-plus" @click="add">{{ control?.labels.add ?? $t('cms.add_hours') }}</UButton>
    </template>
    <template v-else-if="concern === 'name'"><p class="mb-2 text-sm text-muted">{{ control ? `${nameLimit - editor.draft.value.public_name.length}/${nameLimit} ${control.labels.available}` : $t('cms.value_1_100_available', { value_1: nameLimit - editor.draft.value.public_name.length }) }}</p><UInput v-model="editor.draft.value.public_name" :aria-label="control?.labels.input ?? $t('cms.name')" :maxlength="nameLimit" variant="none" :ui="{ base: 'px-0 text-2xl md:text-2xl' }" class="w-full" /></template>
    <template v-else-if="concern === 'bio'"><p class="mb-2 text-sm text-muted">{{ control ? `${bioLimit - editor.draft.value.public_bio.length}/${bioLimit} ${control.labels.available}` : $t('cms.value_1_2000_available', { value_1: bioLimit - editor.draft.value.public_bio.length }) }}</p><UTextarea ref="bioTextarea" v-model="editor.draft.value.public_bio" :aria-label="control?.labels.input ?? $t('cms.about_you')" :maxlength="bioLimit" variant="none" :rows="1" :ui="{ base: 'p-0 resize-none text-base leading-relaxed' }" class="w-full" /></template>
    <template v-else-if="concern === 'photo' && editor.self">
     <UAvatar :src="editor.draft.value.public_photo_url ?? undefined" icon="i-lucide-user" size="3xl" class="mb-6" :style="avatarSize ? { height: `${avatarSize}px`, width: `${avatarSize}px` } : undefined" />
     <div class="flex gap-3"><UButton color="neutral" variant="outline" :disabled="!accountPhoto" @click="editor.draft.value.public_photo_url = accountPhoto">{{ control?.labels.use_account ?? $t('cms.use_your_account_photo') }}</UButton><UButton v-if="editor.draft.value.public_photo_url" color="neutral" variant="ghost" @click="editor.draft.value.public_photo_url = null">{{ control?.labels.remove ?? $t('cms.remove_photo') }}</UButton></div>
    </template>
    <template v-else-if="concern === 'photo'">
     <MediaPicker :organization-id="editor.organizationId" accept="image" :title="control?.labels.choose ?? $t('cms.select_profile_photo')" :disabled="editor.saving.value" @change="photo">
      <span class="inline-flex items-center gap-4"><UAvatar :src="editor.draft.value.public_photo_url ?? undefined" icon="i-lucide-user" size="3xl" /><span class="text-sm font-medium text-highlighted">{{ editor.draft.value.public_photo_url ? control?.labels.change ?? $t('cms.change_photo') : control?.labels.add ?? $t('cms.add_a_photo') }}</span></span>
     </MediaPicker>
     <UButton v-if="editor.draft.value.public_photo_url" class="mt-4" color="neutral" variant="ghost" :disabled="editor.saving.value" :label="control?.labels.remove ?? $t('cms.remove_photo')" @click="photo(null)" />
    </template>
    <SettingRow v-else-if="concern === 'published'" v-model="editor.draft.value.public_approved" :label="control?.labels.input ?? $t('cms.publish_profile')" />
    <UButton v-if="editor.recovery.value?.status === 'conflict'" class="mt-6" color="neutral" variant="outline" :loading="editor.saving.value" @click="editor.load">{{ control?.labels.use_saved ?? $t('cms.use_saved_values') }}</UButton>
  </template>
 </DashboardLeafPanel>
</template>
<script setup lang="ts">
import {useTextareaAutosize} from '@vueuse/core'
import BookingTimezoneSelect from '~/components/booking/BookingTimezoneSelect.vue'
import MediaPicker,{type MediaSummary} from '~/lib/components/workspace/media/MediaPicker.vue'
import SettingRow from './SettingRow.vue'
import {authClient} from '~/lib/auth-client'
import {useMemberAvailabilityEditor} from '~/composables/useMemberAvailabilityEditor'
import {WEEK_ROWS} from '~/lib/components/workspace/location/hours'
import {TIMEZONE_OPTIONS} from '~/utils/timezone'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import type {WorkingHours} from '~/shared/member-scheduling'
const { t } = useI18n()
const props = defineProps<{ concern: string; title?: string; avatarSize?: number; control?: NonNullable<CatalogScreenDocument['schedule_control']> }>()
const editor=useMemberAvailabilityEditor()
const session=authClient.useSession()
const day=computed(()=>WEEK_ROWS.find(d=>d.slug===props.concern))
const labels = computed<Record<string, string>>(() => ({
 timezone: t('cms.timezone'), name: t('cms.name'), photo: t('cms.photo'),
 bio: t('cms.about_you'), published: t('cms.publish_profile'),
}))
const title = computed(() => props.title ?? day.value?.label ?? labels.value[props.concern] ?? '')
const nameLimit = computed(() => props.control?.max_length ?? 100)
const bioLimit = computed(() => props.control?.max_length ?? 2000)
const lead=computed(()=>{
 if (props.control) return props.control.lead
 if(props.concern==='published')return 'Publish this name, photo and bio on the offerings you host. A public name is required. Working hours and existing booking assignments stay unchanged.'
 if(['name','photo','bio'].includes(props.concern))return 'Saving changes removes approval until an owner or admin publishes the profile again.'
 if(!editor.record.value?.timezone)return props.concern==='timezone'?'Choose a timezone before adding working hours and time off.':day.value?'Choose your timezone in Hours before adding working hours.':undefined
 return undefined
})
const saveDisabled=computed(()=>!editor.loaded.value || !editor.dirty.value || editor.recovery.value?.status==='conflict' || (props.concern==='timezone'?!editor.draft.value.timezone:Boolean(day.value)&&!editor.record.value?.timezone))
const accountPhoto = computed(() => editor.self ? session.value.data?.user?.image ?? null : null)
const bioTextarea=useTemplateRef('bioTextarea')
useTextareaAutosize({element:computed(()=>bioTextarea.value?.textareaRef),input:computed(()=>editor.draft.value.public_bio)})
watch(()=>props.concern,()=>editor.revert())
watchEffect(()=>{if(!title.value || (props.concern==='published'&&!editor.admin))showError(createError({statusCode:404,get statusMessage() { return t('cms.page_not_found') }}))})
const timezoneOptions=computed(()=>[...new Set([...(editor.draft.value.timezone?[editor.draft.value.timezone]:[]),...TIMEZONE_OPTIONS])])
const slots=computed(()=>editor.draft.value.weekly?.filter(slot=>slot.weekday===day.value?.value)??[])
function remove(slot:WorkingHours){if(editor.draft.value.weekly)editor.draft.value.weekly=editor.draft.value.weekly.filter(w=>w!==slot)}
function add(){if(day.value&&editor.draft.value.weekly)editor.draft.value.weekly.push({weekday:day.value.value,start:props.control?.default_start ?? '09:00',end:props.control?.default_end ?? '17:00'})}
function setAvailable(value:boolean){if(value)add();else if(day.value&&editor.draft.value.weekly)editor.draft.value.weekly=editor.draft.value.weekly.filter(w=>w.weekday!==day.value!.value)}
async function save(){await editor.save(day.value?'weekly':props.concern)}
function photo(asset:MediaSummary|null){if(asset&&!asset.public_url){editor.error.value=t('cms.this_photo_is_not_ready_yet');return}editor.draft.value.public_photo_url=asset?.public_url??null}
onBeforeUnmount(editor.revert)
</script>
