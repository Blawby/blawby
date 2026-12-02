<template>
  <div class="min-h-screen bg-default text-default">
    <section class="tenant-container max-w-2xl py-16">
      <div v-if="validationStatus === 'idle' || validationStatus === 'pending'" class="rounded-lg border border-default p-8">
        <div class="h-5 w-40 animate-pulse rounded bg-elevated" />
        <div class="mt-4 h-20 animate-pulse rounded bg-elevated" />
      </div>

      <div v-else-if="loadError" class="rounded-lg border border-default p-8">
        <h1 class="text-2xl font-semibold">{{ t('cms.review_link_unavailable') }}</h1>
        <p class="mt-3 text-sm text-muted">{{ loadError }}</p>
      </div>

      <div v-else-if="optedOut" class="rounded-lg border border-default p-8">
        <h1 class="text-2xl font-semibold">{{ t('cms.review_opted_out') }}</h1>
      </div>

      <template v-else-if="requestData">
        <p class="tenant-eyebrow text-muted">{{ requestData.organization.name }}</p>
        <h1 class="mt-3 text-3xl font-semibold">{{ submitted ? t('cms.thank_you') : t('cms.how_was_visit') }}</h1>
        <p v-if="!submitted" class="mt-3 text-sm text-muted">{{ [requestData.visit.title, requestData.visit.at].filter(Boolean).join(' · ') }}</p>

        <!-- Ratings, then the public review, then what only the business reads, then the confirmation: one step at a time. -->
        <UStepper ref="stepper" v-model="step" :items="steps" :linear="true" disabled class="mt-10" data-testid="review-steps">
          <template #ratings>
            <div class="space-y-8 pt-8">
              <div v-if="requestData.location.google_review_url" class="rounded-xl border border-default bg-elevated p-5" data-testid="review-google-prompt">
                <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div>
                    <p class="font-semibold text-highlighted">{{ t('cms.review_google_maps') }}</p>
                    <p class="mt-1 text-sm text-muted">{{ t('cms.review_google_prompt') }}</p>
                  </div>
                  <UButton
                    :label="t('cms.open_google_maps')"
                    color="neutral"
                    variant="outline"
                    class="shrink-0 self-start sm:self-center"
                    data-testid="review-google-button"
                    @click="openGoogleReview"
                  />
                </div>
              </div>

              <div>
                <p id="overall-rating-label" class="text-base font-semibold text-highlighted">{{ t('cms.overall_rating') }}</p>
                <UInputRating v-model="rating" size="xl" class="mt-3" aria-labelledby="overall-rating-label" data-testid="review-overall-rating">
                  <template #item="{ filled }"><TenantIcon name="star" :solid="filled" class="block size-full" :class="filled ? '' : 'text-muted'" /></template>
                </UInputRating>
              </div>
              <div class="space-y-5 border-t border-default pt-6">
                <p class="text-sm text-muted">{{ t('cms.optional_ratings') }}</p>
                <div v-for="question in requestData.questions" :key="question.key" class="flex flex-wrap items-center justify-between gap-3">
                  <p :id="`rating-${question.key}`" class="text-sm font-medium text-highlighted">{{ question.label }}</p>
                  <UInputRating v-model="categories[question.key]" clearable :aria-labelledby="`rating-${question.key}`" :data-testid="`review-category-${question.key}`">
                    <!-- A chosen star is solid, as on the site's review cards: color alone does not show it on every theme. -->
                    <template #item="{ filled }"><TenantIcon name="star" :solid="filled" class="block size-full" :class="filled ? '' : 'text-muted'" /></template>
                  </UInputRating>
                </div>
              </div>
            </div>
          </template>

          <template #public>
            <div class="space-y-6 pt-8">
              <USwitch v-model="publish" :label="t('cms.share_public_review')" :description="t('cms.public_review_notice', { organization: requestData.organization.name })" data-testid="review-publish" />
              <template v-if="publish">
                <UFormField :label="t('cms.show_my_name')">
                  <URadioGroup v-model="displayName" :items="requestData.display_names" />
                </UFormField>
                <UFormField :label="t('cms.title')" :hint="t('cms.optional')">
                  <UInput v-model="title" maxlength="120" class="w-full" />
                </UFormField>
                <UFormField :label="t('cms.your_review')" :hint="`${content.trim().length}/2000`">
                  <UTextarea v-model="content" :rows="6" maxlength="2000" class="w-full" data-testid="review-content" />
                </UFormField>
                <div>
                  <div class="flex items-center justify-between gap-3">
                    <label class="text-sm font-medium" for="review-media">{{ t('site.photos.gallery_title') }}</label>
                    <span class="text-xs text-muted">{{ t('cms.review_media_count', { images: imageCount, videos: videoCount }) }}</span>
                  </div>
                  <input
                    id="review-media"
                    ref="mediaInput"
                    class="sr-only"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
                    multiple
                    @change="handleMediaSelect"
                  >
                  <div class="mt-3 flex flex-wrap gap-3">
                    <UButton color="neutral" variant="outline" :label="uploadingMedia ? t('cms.uploading') : t('cms.add_media')" :disabled="uploadingMedia || removingMediaAssetId !== null" @click="mediaInput?.click()" />
                    <div v-for="item in media" :key="item.asset_id" class="relative h-20 w-20 overflow-hidden rounded-lg border border-default bg-elevated">
                      <img v-if="item.preview_url && item.kind === 'image'" :src="item.preview_url" alt="" class="h-full w-full object-cover">
                      <div v-else class="flex h-full w-full items-center justify-center text-xs text-muted">{{ t('cms_metadata.registry.video_d534be') }}</div>
                      <UButton class="absolute right-1 top-1" size="xs" color="neutral" icon="i-lucide-x" :disabled="removingMediaAssetId !== null" :aria-label="removingMediaAssetId === item.asset_id ? t('cms.removing_media') : t('cms.remove_media')" @click="removeMedia(item.asset_id)" />
                    </div>
                  </div>
                  <p v-if="mediaError" class="mt-3 text-sm text-error">{{ mediaError }}</p>
                </div>
              </template>
            </div>
          </template>

          <template #private>
            <div class="space-y-4 pt-8">
              <UFormField :label="t('cms.private_feedback_prompt')" :description="t('cms.private_review_notice', { organization: requestData.organization.name })" :hint="t('cms.optional')">
                <UTextarea v-model="privateFeedback" :rows="6" maxlength="2000" class="w-full" data-testid="review-private-feedback" />
              </UFormField>
            </div>
          </template>

          <template #done>
            <div class="space-y-6 pt-8" data-testid="review-confirmation">
              <p class="text-sm text-muted">
                <template v-if="publish">{{ t('cms.public_review_sent', { organization: requestData.organization.name }) }}</template>
                <template v-else>{{ t('cms.private_review_sent', { organization: requestData.organization.name }) }}</template>
              </p>
              <UButton v-if="publish && requestData.location.google_review_url" :label="copyButtonLabel" @click="copyAndOpenGoogle" />
              <GuestAccountPrompt />
            </div>
          </template>
        </UStepper>

        <UAlert v-if="submitError" class="mt-6" color="error" variant="soft" :description="submitError" />

        <div v-if="!submitted" class="mt-8 flex flex-wrap items-center justify-between gap-3">
          <UButton v-if="step !== 'ratings'" :label="t('cms.back')" color="neutral" variant="ghost" :disabled="submitting" @click="stepper?.prev()" />
          <UButton v-else :label="t('cms.opt_out_review_emails')" color="neutral" variant="link" @click="optOut" />
          <UButton v-if="step !== 'private'" :label="t('cms.next')" :disabled="!stepValid" @click="next" />
          <UButton v-else :label="t('cms.submit')" :loading="submitting" :disabled="removingMediaAssetId !== null" @click="submitReview" />
        </div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import GuestAccountPrompt from '~/components/booking/GuestAccountPrompt.vue'
import { $fetch } from 'ofetch'
import { REVIEW_VIDEO_MAX_BYTES, REVIEW_VIDEO_MAX_LABEL } from '~/config/media-limits'

definePageMeta({ layout: 'tenant' })

const { t, locale } = useI18n()
const route = useRoute()
const token = computed(() => String(route.query.token || ''))

type Step = 'ratings' | 'public' | 'private' | 'done'
const steps = computed<Array<{ value: Step; slot: Step; title: string }>>(() => [
  { value: 'ratings', slot: 'ratings', title: t('cms.ratings') },
  { value: 'public', slot: 'public', title: t('cms.public_review') },
  { value: 'private', slot: 'private', title: t('cms.private_feedback') },
  { value: 'done', slot: 'done', title: t('cms.done') },
])
const step = ref<Step>('ratings')
const stepper = useTemplateRef<{ next: () => void; prev: () => void }>('stepper')

// The overall rating is asked for explicitly; nothing is preselected.
const rating = ref(0)
const categories = reactive<Record<string, number | undefined>>({})
const publish = ref(false)
const displayName = ref('')
const title = ref('')
const content = ref('')
const privateFeedback = ref('')
const submitting = ref(false)
const submitted = computed(() => step.value === 'done')
const optedOut = ref(false)
const submitError = ref('')
const copyState = ref<'copy' | 'copied' | 'failed'>('copy')
const copyButtonLabel = computed(() => copyState.value === 'copied' ? t('cms.review_copied_google') : copyState.value === 'failed' ? t('cms.review_copy_failed_google') : t('cms.copy_review_google'))
const mediaError = ref('')
const uploadingMedia = ref(false)
const removingMediaAssetId = ref<string | null>(null)
const mediaInput = ref<HTMLInputElement | null>(null)
const media = ref<Array<{ asset_id: string; kind: 'image' | 'video'; preview_url: string | null }>>([])
const activeVideoUploads = new Set<AbortController>()
const imageCount = computed(() => media.value.filter(item => item.kind === 'image').length)
const videoCount = computed(() => media.value.filter(item => item.kind === 'video').length)

const { data: requestData, status: validationStatus, error: validationError } = await useAsyncData<{
  request: { id: string; booking_type: string; expires_at: string }
  organization: { id: string; name: string }
  visit: { subject: string; title: string | null; at: string; location_title: string | null }
  questions: Array<{ key: string; label: string }>
  location: { google_review_url: string | null }
  display_names: string[]
}>(() => `review-request-validation-${token.value}-${locale.value}`, () =>
  $fetch('/api/public/review-requests/validate', { query: { token: token.value, locale: locale.value } }),
// The link is the guest's private credential: it is read in their browser, as
// a booking-change link is, never during the server render.
{ server: false })
const loadError = computed(() => validationError.value ? t('cms.review_link_expired') : '')
watch(requestData, (data) => { if (data && !displayName.value) displayName.value = data.display_names[0] ?? '' }, { immediate: true })

// Each step asks only for what it needs: an overall rating, then — if the guest shares one — the public text.
const stepValid = computed(() => step.value === 'ratings'
  ? rating.value >= 1
  : step.value === 'public'
    ? !publish.value || (content.value.trim().length >= 10 && Boolean(displayName.value) && !uploadingMedia.value)
    : true)

async function next() {
  submitError.value = ''
  // Media belongs to the public review; turning it off removes what was uploaded for it.
  if (step.value === 'public' && !publish.value) {
    for (const item of [...media.value]) await removeMedia(item.asset_id)
    if (media.value.length) return
    title.value = ''
    content.value = ''
  }
  stepper.value?.next()
}

onBeforeUnmount(() => {
  for (const controller of activeVideoUploads) controller.abort()
  for (const item of media.value) {
    if (item.preview_url) URL.revokeObjectURL(item.preview_url)
  }
})

async function handleMediaSelect(event: Event) {
  mediaError.value = ''
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || !requestData.value?.request?.id) return

  uploadingMedia.value = true
  try {
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        if (imageCount.value >= 5) throw new Error(t('cms.review_photo_limit'))
        await uploadImage(file)
      } else if (file.type === 'video/mp4' || file.type === 'video/webm') {
        if (videoCount.value >= 2) throw new Error(t('cms.review_video_limit'))
        await uploadVideo(file)
      } else {
        throw new Error(t('cms.review_media_types'))
      }
    }
  } catch (error) {
    mediaError.value = error instanceof Error ? error.message : t('cms.media_upload_failed')
  } finally {
    uploadingMedia.value = false
  }
}

async function uploadImage(file: File) {
  const requestId = requestData.value?.request?.id
  if (!requestId) return
  const form = new FormData()
  form.append('image', file)
  const uploaded = await postReviewMedia(requestId, form, 'image')
  media.value.push({ asset_id: uploaded.asset_id, kind: 'image', preview_url: URL.createObjectURL(file) })
}

async function uploadVideo(file: File) {
  const requestId = requestData.value?.request?.id
  if (!requestId) return
  if (file.size > REVIEW_VIDEO_MAX_BYTES) throw new Error(t('cms.review_video_size', { limit: REVIEW_VIDEO_MAX_LABEL }))

  const controller = new AbortController()
  activeVideoUploads.add(controller)
  try {
    const poster = await generateVideoThumbnail(file)
    const form = new FormData()
    form.append('video', file)
    form.append('thumbnail', poster)
    const uploaded = await postReviewMedia(requestId, form, 'video', controller.signal)
    media.value.push({ asset_id: uploaded.asset_id, kind: 'video', preview_url: uploaded.thumbnail_url })
  } finally {
    activeVideoUploads.delete(controller)
  }
}

// Photos and videos share one upload route. The asset is active and placed on
// the review request when this returns; a response that names an asset but
// breaks the contract is discarded so nothing is left attached.
async function postReviewMedia(requestId: string, form: FormData, kind: 'image' | 'video', signal?: AbortSignal) {
  let assetId: string | null = null
  try {
    const response = await fetch(`/api/public/review-requests/${encodeURIComponent(requestId)}/media/upload`, {
      method: 'POST',
      headers: { 'x-review-token': token.value },
      body: form,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
    })

    let payload: unknown
    try {
      payload = await response.json()
    } catch (error) {
      throw normalizeApiError({
        statusCode: 502,
        message: t('cms.api_response_contract'),
        response,
        data: {},
        cause: error,
      })
    }

    if (!response.ok) {
      throw normalizeApiError({ statusCode: response.status, response, data: payload })
    }
    if (isRecord(payload) && typeof payload.asset_id === 'string') assetId = payload.asset_id
    if (
      !isRecord(payload)
      || typeof payload.asset_id !== 'string'
      || typeof payload.public_url !== 'string'
      || (kind === 'video' ? typeof payload.thumbnail_url !== 'string' : !(payload.thumbnail_url === null || typeof payload.thumbnail_url === 'string'))
      || payload.kind !== kind
      || payload.status !== 'active'
    ) {
      throw normalizeApiError({
        statusCode: 502,
        message: t('cms.api_response_contract'),
        response,
        data: isRecord(payload) ? payload : {},
      })
    }
    return { asset_id: payload.asset_id, thumbnail_url: payload.thumbnail_url as string | null }
  } catch (error) {
    if (assetId) {
      try {
        await discardReviewMedia(requestId, assetId)
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], kind === 'image' ? t('cms.photo_upload_cleanup_failed') : t('cms.video_upload_cleanup_failed'), { cause: cleanupError })
      }
    }
    throw normalizeApiError(error, kind === 'image' ? t('cms.photo_upload_failed') : t('cms.video_upload_failed'))
  }
}

async function removeMedia(assetId: string) {
  if (removingMediaAssetId.value) return
  const requestId = requestData.value?.request?.id
  const item = media.value.find(entry => entry.asset_id === assetId)
  if (!requestId || !item) return

  mediaError.value = ''
  removingMediaAssetId.value = assetId
  try {
    await discardReviewMedia(requestId, assetId)

    if (item.preview_url) URL.revokeObjectURL(item.preview_url)
    media.value = media.value.filter(entry => entry.asset_id !== assetId)
  } catch (error) {
    mediaError.value = error instanceof Error
      ? error.message
      : t('cms.media_remove_failed')
  } finally {
    removingMediaAssetId.value = null
  }
}

function discardReviewMedia(requestId: string, assetId: string) {
  return publicApiMutation<{ deleted: true; asset_id: string }>(
    `/api/public/review-requests/${encodeURIComponent(requestId)}/media/${encodeURIComponent(assetId)}`,
    {
      method: 'DELETE',
      body: { token: token.value },
      validate: (value): value is { deleted: true; asset_id: string } =>
        isRecord(value) && value.deleted === true && value.asset_id === assetId,
    },
  )
}

async function submitReview() {
  submitError.value = ''
  if (removingMediaAssetId.value) {
    submitError.value = t('cms.wait_media_removal')
    return
  }
  submitting.value = true
  try {
    const status = publish.value ? 'pending' : 'private'
    await publicApiMutation<{ success: true; reviewId: string; status: 'pending' | 'private' }>('/api/public/review-requests/submit', {
      method: 'POST',
      body: {
        token: token.value,
        rating: rating.value,
        // A question the guest skipped is left out, never sent as a score.
        categories: Object.fromEntries(Object.entries(categories).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= 1)),
        publish: publish.value,
        ...(publish.value ? { displayName: displayName.value, title: title.value, content: content.value } : {}),
        privateFeedback: privateFeedback.value,
      },
      validate: (value): value is { success: true; reviewId: string; status: 'pending' | 'private' } =>
        isRecord(value)
        && value.success === true
        && typeof value.reviewId === 'string'
        && value.status === status,
    })
    stepper.value?.next()
  } catch (error) {
    submitError.value = (error as { data?: { error?: string } })?.data?.error || t('cms.review_submit_failed')
  } finally {
    submitting.value = false
  }
}

async function openGoogleReview() {
  const googleUrl = requestData.value?.location?.google_review_url
  if (!googleUrl) return

  window.open(googleUrl, '_blank', 'noopener')
  try {
    await publicApiMutation('/api/public/review-requests/google-click', {
      method: 'POST',
      body: { token: token.value },
      validate: (v): v is { recorded: true } => isRecord(v) && v.recorded === true,
    })
  } catch (error) {
    submitError.value = (error as { data?: { error?: string } })?.data?.error || t('cms.review_google_click_failed')
  }
}

async function copyAndOpenGoogle() {
  const googleUrl = requestData.value?.location?.google_review_url
  if (!googleUrl) return

  const reviewText = [title.value, content.value].filter(Boolean).join('\n\n')
  if (reviewText && navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(reviewText).then(
      () => { copyState.value = 'copied' },
      () => { copyState.value = 'failed' },
    )
  }
  await openGoogleReview()
}

async function optOut() {
  submitError.value = ''
  try {
    await publicApiMutation<{ opted_out: true }>('/api/public/review-requests/opt-out', {
      method: 'POST',
      body: { token: token.value },
      validate: (value): value is { opted_out: true } =>
        isRecord(value) && value.opted_out === true,
    })
    optedOut.value = true
  } catch (error) {
    submitError.value = (error as { data?: { error?: string } })?.data?.error || t('cms.review_opt_out_failed')
  }
}

useSocialMetadata(() => ({
  path: '/review-submit',
  title: t('cms.leave_review'),
  description: requestData.value ? t('cms.review_visit_description', { organization: requestData.value.organization.name }) : t('cms.review_visit'),
  socialImage: null,
  discoverability: 'private',
}))
useHead({ meta: [{ name: 'referrer', content: 'no-referrer' }] })
</script>
