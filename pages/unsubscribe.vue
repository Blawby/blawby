<template>
  <UCard variant="subtle" class="rounded-2xl">
    <div class="space-y-4 p-2 text-center">
      <h1 class="text-xl font-semibold text-highlighted">{{ heading }}</h1>
      <p class="text-sm text-muted">{{ message }}</p>
      <UButton v-if="state === 'ready'" size="lg" :loading="submitting" @click="submit"> {{ $t('cms.unsubscribe') }} </UButton>
      <UButton v-else-if="state === 'done' && !reviewToken && !rentToken" to="/dashboard/account/profile/notifications" variant="subtle" size="lg"> {{ $t('cms.manage_all_notifications') }} </UButton>

      <!-- Turning everything in a category off is rarely what someone wants;
           the settings index is one link away before they commit to it. -->
      <p v-if="state === 'ready' && !reviewToken && !rentToken" class="text-sm text-muted"> <i18n-t keypath="cms.or_content_1" scope="global"><template #content_1><NuxtLink to="/dashboard/account/profile/notifications" class="underline underline-offset-2">{{ $t('cms.choose_exactly_what_you_receive') }}</NuxtLink></template></i18n-t> </p>
    </div>
  </UCard>
</template>

<script setup lang="ts">
import { isNotificationCategory } from '~/shared/notification-categories'
import { notificationCategoryLabels } from '~/shared/platform-locales'
const { t } = useI18n()


// The click, not the page load, performs the write. A mail client or link
// scanner that prefetches the URL must not silently unsubscribe someone —
// which is also why the one-click header points at the POST endpoint and this
// page only ever reads the query.
// The `access` layout: a centred public panel that pulls in the platform
// stylesheet, the same frame sign-in and password reset use. This link arrives
// from an email, so it is reached signed out.
definePageMeta({ layout: 'access', auth: false })

const route = useRoute()
const { locale } = useI18n()
const state = ref<'ready' | 'done' | 'invalid'>('invalid')
const submitting = ref(false)
const failure = ref('')

const rentToken = computed(() => typeof route.query.rentToken === 'string' ? route.query.rentToken : '')
const reviewToken = computed(() => typeof route.query.reviewToken === 'string' ? route.query.reviewToken : '')
const category = computed(() => (isNotificationCategory(route.query.category) ? route.query.category : null))
const categoryLabel = computed(() => (category.value ? notificationCategoryLabels([], locale.value)[category.value] : ''))

onMounted(() => {
  state.value = rentToken.value || reviewToken.value || (category.value && typeof route.query.user === 'string' && typeof route.query.token === 'string')
    ? 'ready'
    : 'invalid'
})

const heading = computed(() => {
  if (state.value === 'done') return 'You are unsubscribed'
  if (state.value === 'invalid') return 'This link is not valid'
  if (rentToken.value) return 'Unsubscribe from rent reminders?'
  if (reviewToken.value) return 'Unsubscribe from review emails?'
  return `Unsubscribe from ${categoryLabel.value}?`
})

const message = computed(() => {
  if (failure.value) return failure.value
  if (rentToken.value) return state.value === 'done' ? 'Rent reminders are off for this reservation.' : 'Turn off rent reminders for this reservation.'
  if (reviewToken.value) return state.value === 'done' ? 'You’ve unsubscribed from review emails.' : 'Turn off review emails for your account or, for an unlinked booking, close this invitation.'
  if (state.value === 'done') return `You will no longer receive ${categoryLabel.value} emails. Everything else is unchanged.`
  if (state.value === 'invalid') return 'This unsubscribe link is incomplete or has expired. Open your notification settings to change what you receive.'
  return 'You will stop receiving these emails. Other notifications are unaffected.'
})

async function submit() {
  submitting.value = true
  failure.value = ''
  try {
    if (rentToken.value) {
      await publicApiMutation('/api/public/notifications/rent-unsubscribe', {
        method: 'POST', query: { organization: route.query.organization, rentBooking: route.query.rentBooking, rentToken: rentToken.value },
        validate: (value): value is { opted_out: true } => isRecord(value) && value.opted_out === true,
      })
    } else if (reviewToken.value) {
      await publicApiMutation('/api/public/review-requests/opt-out', {
        method: 'POST',
        query: { token: reviewToken.value },
        validate: (value): value is { opted_out: true } => isRecord(value) && value.opted_out === true,
      })
    } else {
      await publicApiMutation('/api/public/notifications/unsubscribe', {
        method: 'POST',
        query: { user: route.query.user, category: route.query.category, token: route.query.token },
        validate: (value): value is { success: true; category: string } => isRecord(value) && value.success === true && typeof value.category === 'string' && value.category === route.query.category,
      })
    }
    state.value = 'done'
  } catch (cause) {
    failure.value = cause instanceof Error ? cause.message : 'Unsubscribing failed. Please try again.'
  } finally {
    submitting.value = false
  }
}

useSocialMetadata({
  path: '/unsubscribe',
  get title() { return t('cms.unsubscribe_blawby') },
  get description() { return t('cms.manage_your_email_subscription_preferences') },
  socialImage: null,
  discoverability: 'private',
})
</script>
