<template>
  <div class="rounded-2xl border border-default bg-default p-5 shadow-sm">
    <div v-if="title || description" class="mb-4">
      <p v-if="title" class="text-sm font-semibold text-default">{{ title }}</p>
      <p v-if="description" class="mt-1 text-sm leading-relaxed text-muted">{{ description }}</p>
    </div>

    <UAlert v-if="submitError" role="alert" class="mb-4" color="error" variant="soft" :description="submitError" />
    <div v-if="submitted" role="status" class="mb-4 rounded-lg border border-green-500/30 bg-green-500/5 px-4 py-3 text-sm text-green-600"> {{ $t('cms.message_sent_successfully') }} </div>

    <form class="space-y-4" novalidate @submit.prevent="handleSubmit">
      <div class="grid gap-4 sm:grid-cols-2">
        <TenantFormField v-slot="{ id, describedBy, invalid }" :label="$t('cms.name')" name="name" required :error="fieldError('name')">
          <input :id="id" v-model="form.name" type="text" :placeholder="$t('cms.your_name')" :class="inputClass" :aria-describedby="describedBy" :aria-invalid="invalid" />
        </TenantFormField>
        <TenantFormField v-slot="{ id, describedBy, invalid }" :label="$t('cms.email')" name="email" required :error="fieldError('email')">
          <input :id="id" v-model="form.email" type="email" :placeholder="$t('cms.you_example_com')" :class="inputClass" :aria-describedby="describedBy" :aria-invalid="invalid" />
        </TenantFormField>
      </div>

      <TenantFormField v-slot="{ id, describedBy, invalid }" :label="$t('cms.topic')" name="topic" required :error="fieldError('topic')">
        <input :id="id" v-model="form.topic" type="text" :placeholder="$t('cms.what_do_you_need_help_with')" :class="inputClass" :aria-describedby="describedBy" :aria-invalid="invalid" />
      </TenantFormField>

      <TenantFormField v-slot="{ id, describedBy, invalid }" :label="$t('cms.message')" name="message" required :error="fieldError('message')">
        <textarea :id="id" v-model="form.message" rows="5" :placeholder="$t('cms.share_the_details')" :class="inputClass" :aria-describedby="describedBy" :aria-invalid="invalid" />
      </TenantFormField>

      <label class="flex items-start gap-3 rounded-xl border border-default bg-elevated/60 px-4 py-3 text-sm">
        <input v-model="form.consent" type="checkbox" class="mt-0.5 size-4 rounded border-default" />
        <span class="leading-relaxed text-muted"> {{ $t('cms.i_consent_to_blawby_storing_and_using_these_details_to_respond_to') }} </span>
      </label>
      <p v-if="fieldError('consent')" class="text-sm text-red-500">{{ fieldError('consent') }}</p>

      <div class="flex items-center justify-between gap-3">
        <p class="text-xs text-muted">{{ $t('cms.you_can_edit_everything_before_sending') }}</p>
        <PlatformButton type="submit" size="lg" :loading="submitting" :disabled="submitting || submitted">
          {{ submitted ? $t('cms.message_sent') : submitLabel }}
        </PlatformButton>
      </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { $fetch } from 'ofetch'
import { FORM_INPUT_CLASS } from '~/utils/form-constants'
import { isEmailAddress } from '~/shared/email-address'
const { t } = useI18n()


const props = withDefaults(defineProps<{
  title?: string | null
  description?: string | null
  submitLabel?: string
  source?: string
  routeContext?: string | null
  initialTopic?: string | null
  initialMessage?: string | null
  suggestedSummary?: string | null
  agentMetadata?: ApiValue
}>(), {title: null, description: null, source: 'contact_page', routeContext: '/contact', initialTopic: null, initialMessage: null, suggestedSummary: null, agentMetadata: null})
const submitLabel = computed(() => props.submitLabel === undefined ? t('cms.default_send_message') : props.submitLabel)


const emit = defineEmits<{
  submitted: [{ topic: string; message: string }]
}>()

const inputClass = FORM_INPUT_CLASS
// The help form is the Blawby site's contact form: it files into that site's inbox like every tenant's.
const { id: organizationId } = useTenantOrganization().organization
const { locale } = useI18n()
const form = ref({
  name: '',
  email: '',
  topic: props.initialTopic ?? '',
  message: props.initialMessage ?? '',
  consent: false,
})
const errors = ref<Array<{ name: string; message: string }>>([])
const submitting = ref(false)
const submitted = ref(false)
const submitError = ref<string | null>(null)

watch(() => props.initialTopic, (value) => {
  if (value && !form.value.topic) form.value.topic = value
})

watch(() => props.initialMessage, (value) => {
  if (value && !form.value.message) form.value.message = value
})

function fieldError(name: string) {
  return errors.value.find(error => error.name === name)?.message ?? null
}

function validate() {
  const next: Array<{ name: string; message: string }> = []
  if (!form.value.name.trim()) next.push({ name: 'name', get message() { return t('cms.please_enter_your_name') } })
  if (!form.value.email.trim()) next.push({ name: 'email', get message() { return t('cms.please_enter_your_email') } })
  else if (!isEmailAddress(form.value.email.trim())) next.push({ name: 'email', get message() { return t('cms.please_enter_a_valid_email') } })
  if (!form.value.topic.trim()) next.push({ name: 'topic', get message() { return t('cms.please_add_a_topic') } })
  if (!form.value.message.trim()) next.push({ name: 'message', get message() { return t('cms.please_add_a_message') } })
  if (!form.value.consent) next.push({ name: 'consent', get message() { return t('cms.consent_is_required_before_sending') } })
  return next
}

async function handleSubmit() {
  submitError.value = null
  errors.value = validate()
  if (errors.value.length > 0) return
  if (submitting.value) return

  submitting.value = true
  try {
    if (!organizationId) throw new Error(t('cms.this_form_is_only_available_on_the_blawby_site'))
    await $fetch<unknown>(`/api/public/contact`, {
      method: 'POST',
      body: {
        locale: locale.value,
        name: form.value.name.trim(),
        email: form.value.email.trim(),
        topic: form.value.topic.trim(),
        message: form.value.message.trim(),
        consent: form.value.consent,
        source: props.source,
        route_context: props.routeContext,
        suggested_summary: props.suggestedSummary,
        agent_metadata_json: props.agentMetadata,
      },
    })
    submitted.value = true
    emit('submitted', {
      topic: form.value.topic.trim(),
      message: form.value.message.trim(),
    })
  } catch (error) {
    submitError.value = error instanceof Error ? error.message : t('cms.failed_to_send_message')
  } finally {
    submitting.value = false
  }
}
</script>
