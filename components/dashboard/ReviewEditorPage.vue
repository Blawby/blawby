<template>
  <!-- A review: the guest's words, read-only, and the one thing the owner decides about it. -->
  <DashboardIndexPanel
    id="organization-review-record"
    :title="record ? $t('cms.review_from_value_1', { value_1: record.author_name }) : $t('cms.review')"
    :auto-open="record && record.status !== 'private' ? `${recordPath}/visibility` : null"
  >
    <UAlert
      v-if="loadError"
      class="mb-6"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :title="$t('cms.review_could_not_be_loaded')"
      :description="getErrorMessage(loadError, $t('cms.reviews_request_failed'))"
    />
    <UAlert
      v-if="errorMessage"
      class="mb-6"
      color="error"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :description="errorMessage"
    />
    <div v-if="record" class="mb-6 space-y-3" data-testid="review-record">
      <div class="flex flex-wrap items-center gap-2">
        <UBadge color="warning" variant="soft">{{ $t('cms.value_1_stars', { value_1: record.rating }) }}</UBadge>
        <span class="text-xs text-muted">{{ new Date(record.created_at).toLocaleDateString(locale) }}</span>
      </div>
      <p v-if="record.title" class="text-sm font-semibold text-highlighted">{{ record.title }}</p>
      <p v-if="record.content" class="whitespace-pre-line text-sm text-muted">{{ record.content }}</p>
      <p v-if="record.category_ratings.length" class="text-xs text-muted" data-testid="review-category-ratings">{{ record.category_ratings.map(rating => `${categoryLabel(rating.category)} ${rating.rating}`).join(' · ') }}</p>
      <div v-if="record.private_feedback" class="rounded-md bg-muted px-3 py-2" data-testid="review-private-feedback">
        <p class="text-xs font-medium text-highlighted">{{ $t('cms.private_feedback') }}</p>
        <p class="mt-1 whitespace-pre-line text-sm text-muted">{{ record.private_feedback }}</p>
      </div>
      <p v-if="record.status === 'private'" class="text-sm text-muted">{{ $t('cms.the_guest_shared_this_privately_so_it_can_t_be_published') }}</p>
    </div>
    <EditorNavigationList v-if="record && record.status !== 'private'" :groups="navigationGroups" :active-item="level.child.value" />
  </DashboardIndexPanel>
</template>

<script lang="ts">
import type { InjectionKey, Reactive, Ref } from 'vue'
import { REVIEW_STATUS_LABELS, useDashboardReviews, type TestimonialStatus } from '~/utils/testimonials'

/** The review's visibility draft and the save its leaf commits through. */
export interface ReviewEditor {
  form: Reactive<{ status: TestimonialStatus }>
  saving: Ref<boolean>
  saveDisabled: Ref<boolean>
  errorMessage: Ref<string>
  revert: () => void
  save: () => Promise<void>
}

export const reviewEditorKey = Symbol('review-editor') as InjectionKey<ReviewEditor>
</script>

<script setup lang="ts">
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import { getErrorMessage } from '~/utils/errors'
import { reviewCategories, REVIEW_SUBJECTS } from '~/shared/review-questions'
const { t, locale } = useI18n()


const questions = computed(() => REVIEW_SUBJECTS.flatMap(subject => [...reviewCategories(locale.value)[subject]]))
function categoryLabel(key: string) {
  const question = questions.value.find(question => question.key === key)
  if (!question) throw new Error(`Unknown review category: ${key}`)
  return question.label
}

// The location the URL scopes this to with `?location_id=`, or none for the whole site.
const locationScope = useLocationScope()

const route = useRoute()
const router = useRouter()
const dashboardApi = useDashboardApi()
const realtime = useDashboardInvalidations()
const level = useRouteLevel()
const organizationId = useDashboardOrganizationId()

const reviewId = computed(() => String(route.params.review_id ?? ''))
const recordPath = computed(() => `/dashboard/${String(route.params.org_slug)}/website/reviews/${reviewId.value}`)
const form = useState(`review-draft-${organizationId}-${locationScope.value ?? 'organization'}-${reviewId.value}`, () => ({ status: 'pending' as TestimonialStatus })).value
const saving = ref(false)
const errorMessage = ref('')

const { data, error: loadError } = await useDashboardReviews(organizationId, locationScope)

const record = computed(() => data.value?.reviews.find(row => row.id === reviewId.value) ?? null)
// A review that is not there is not a page, so it 404s rather than rendering an empty record.
watchEffect(() => {
  if (data.value && !record.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.review_not_found') } }))
})
watch(record, (row) => { if (row) form.status = row.status }, { immediate: true })

const navigationGroups = computed<EditorNavigationGroup[]>(() => [
  {
    id: 'review',
    items: [
      { id: 'visibility', get label() { return t('cms.status') }, summary: REVIEW_STATUS_LABELS[form.status], to: router.resolve({ path: `${recordPath.value}/visibility`, query: route.query }).fullPath },
    ],
  },
])

// A guest review arrives pending; the owner's decision is publish or archive, never back to pending.
const saveDisabled = computed(() => !record.value || record.value.status === 'private' || form.status === record.value.status || form.status === 'pending' || form.status === 'private')

async function save() {
  const row = record.value
  if (!row) return
  saving.value = true
  errorMessage.value = ''
  try {
    const status = form.status
    const saved = await dashboardApi(`/api/editor/organizations/${organizationId}/reviews/${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      body: { status },
      validate: (value): value is { review_id: string; status: TestimonialStatus } =>
        isRecord(value) && value.review_id === row.id && value.status === status,
    })
    if (data.value) data.value = { reviews: data.value.reviews.map(review => review.id === saved.review_id
      ? { ...review, status: saved.status }
      : review) }
    const held = realtime.held.begin(`website:dashboard-reviews:${organizationId}:${locationScope.value ?? ''}`, businessChanged)
    realtime.held.hold(held, data.value, Date.now() + 30_000, 16)
    await level.close()
  } catch (error) {
    errorMessage.value = getErrorMessage(error, t('cms.review_could_not_be_updated'))
  } finally {
    saving.value = false
  }
}

/** A cancelled leaf puts the stored status back before it closes. */
function revert() {
  if (record.value) form.status = record.value.status
}

provide(reviewEditorKey, { form, saving, saveDisabled, errorMessage, revert, save })

useSeoMeta({ title: () => t('cms.review_blawby_dashboard'), robots: 'noindex, nofollow' })
</script>
