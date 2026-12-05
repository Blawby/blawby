<template>
  <div class="border-b border-default py-6 last:border-b-0">
    <div class="flex items-start justify-between gap-4">
      <div class="flex min-w-0 items-center gap-4">
        <UAvatar v-if="field.kind === 'photo'" :src="field.display_url || field.value || undefined"
          icon="i-lucide-user" :style="imageSize ? { width: imageSize + 'px', height: imageSize + 'px' } : undefined" />
        <div class="min-w-0">
          <p class="font-semibold text-highlighted">{{ field.label }}</p>
          <p v-if="field.kind !== 'photo' && !open && (field.value || field.empty_label)" class="mt-1 break-words text-sm text-muted">
            {{ field.display_value || field.value || field.empty_label }}
            <UBadge v-if="field.badge" :label="field.badge.label" :color="field.badge.tone" variant="subtle" size="sm" class="ms-2" />
          </p>
          <p v-if="field.hint" class="mt-1 text-sm text-muted">{{ field.hint }}</p>
        </div>
      </div>
      <UButton v-if="edit" variant="link" color="neutral" class="shrink-0" :disabled="pending"
        :label="open ? edit.cancel_label : edit.label" @click="$emit('toggle')" />
    </div>
    <p v-if="failure" role="alert" class="mt-4 text-sm text-error">{{ failure }}</p>
    <div v-if="open && edit" class="mt-4 space-y-4">
      <template v-if="edit.kind === 'upload_avatar'">
        <UInput type="file" accept="image/*" :aria-label="field.label" class="w-full" :disabled="pending" @change="upload" />
        <UButton v-if="edit.remove" variant="link" color="error" :label="edit.remove.label" :disabled="pending" @click="removePhoto" />
      </template>
      <template v-else>
        <PhoneInput v-if="edit.kind === 'verify_phone_number'" :id="fieldId" v-model="draft" autofocus @keydown.enter="submit" />
        <UInput v-else v-model="draft" :aria-label="field.label" class="w-full" autofocus @keydown.enter="submit" />
        <UButton :label="edit.save_label" :disabled="!dirty" :loading="pending" @click="submit" />
      </template>
    </div>
    <section v-if="verification && open && verifyOpen" class="mt-4 space-y-4 rounded-xl border border-default p-4"
      role="group" :aria-label="verification.title">
      <h3 class="font-semibold text-highlighted">{{ verification.title }}</h3>
      <p class="text-sm text-muted">{{ verification.detail.replace('{phone}', formatPhone(phone)) }}</p>
      <UInput v-model="code" inputmode="numeric" autocomplete="one-time-code" :aria-label="verification.code_label"
        :maxlength="verification.code_length" :disabled="pending" class="w-full" @keydown.enter="confirmCode" />
      <p v-if="verifyFailure" role="alert" class="text-sm text-error">{{ verifyFailure }}</p>
      <div class="flex flex-wrap gap-3">
        <UButton :label="edit?.cancel_label" variant="ghost" color="neutral" :disabled="pending" @click="verifyOpen = false" />
        <UButton :label="verification.label" :disabled="code.length !== verification.code_length" :loading="pending" @click="confirmCode" />
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import PhoneInput from '~/components/PhoneInput.vue'
import { authClient } from '~/lib/auth-client'
import type { CatalogField } from '~/shared/catalog-screen'
import { ACCOUNT_SETTINGS_SCREEN_KEY } from '~/shared/account-screen'
import { formatPhone, parsePhoneOrThrow } from '~/utils/phone'

const props = defineProps<{ field: CatalogField; open: boolean; imageSize?: number }>()
const emit = defineEmits<{ toggle: []; saved: [] }>()
const fieldId = useId()
const edit = computed(() => props.field.edit)
const verification = computed(() => edit.value?.kind === 'verify_phone_number' ? edit.value.verify : undefined)
const draft = ref(props.field.value)
const pending = ref(false)
const failure = ref('')
const verifyFailure = ref('')
const phone = ref('')
const code = ref('')
const verifyOpen = ref(false)
const dirty = computed(() => draft.value.trim() !== props.field.value && (props.field.kind !== 'phone' || Boolean(draft.value.trim())))
watch(() => props.open, open => {
  if (open) {
    draft.value = props.field.value
    failure.value = ''
  } else verifyOpen.value = false
})
const session = authClient.useSession()

async function update(mutate: () => Promise<void>, errorState = failure) {
  if (pending.value) return
  pending.value = true
  errorState.value = ''
  try {
    await mutate()
  } catch (error) {
    errorState.value = getErrorMessage(error, 'Your changes could not be saved.')
  } finally {
    pending.value = false
  }
}

async function saved() {
  await session.value.refetch()
  if (session.value.error) throw new Error(session.value.error.message || 'Your session could not be refreshed.')
  await refreshNuxtData(ACCOUNT_SETTINGS_SCREEN_KEY)
  emit('saved')
}

function upload(event: Event) {
  const action = edit.value
  const file = (event.target as HTMLInputElement | null)?.files?.[0]
  if (action?.kind !== 'upload_avatar' || !file) return
  return update(async () => {
    if (file.size > action.max_bytes) throw new Error(`Images must be ${action.max_bytes / 1024 / 1024}MB or smaller.`)
    const body = new FormData()
    body.append(action.field, file)
    const response = await applicationFetch(action.path, {
      method: action.method, body,
      validate: (value): value is { image: string; previous_image_cleanup_error?: string } => isRecord(value)
        && typeof value.image === 'string' && Boolean(value.image.trim())
        && (!Object.hasOwn(value, 'previous_image_cleanup_error') || typeof value.previous_image_cleanup_error === 'string'),
    })
    failure.value = response.previous_image_cleanup_error ?? ''
    await saved()
  })
}

function removePhoto() {
  if (edit.value?.kind !== 'upload_avatar' || !edit.value.remove) return
  return update(async () => {
    await authClient.updateUser({ image: null }, { throw: true })
    await saved()
  })
}

function submit() {
  const action = edit.value
  if (!dirty.value || !action) return
  return update(async () => {
    if (action.kind === 'update_profile_name') {
      await authClient.updateUser({ name: draft.value.trim() }, { throw: true })
      await saved()
    } else if (action.kind === 'verify_phone_number') {
      const number = parsePhoneOrThrow(draft.value)
      await authClient.phoneNumber.sendOtp({ phoneNumber: number }, { throw: true })
      phone.value = number
      code.value = ''
      verifyFailure.value = ''
      verifyOpen.value = true
    }
  })
}

function confirmCode() {
  if (code.value.length !== verification.value?.code_length) return
  return update(async () => {
    await authClient.phoneNumber.verify({ phoneNumber: phone.value, code: code.value, updatePhoneNumber: true }, { throw: true })
    await saved()
    verifyOpen.value = false
  }, verifyFailure)
}
</script>
