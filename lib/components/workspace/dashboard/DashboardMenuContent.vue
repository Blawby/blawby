<template>
  <div class="space-y-6">

    <!--
      Airbnb's hosting Menu leads with two square cards — Earnings and Insights,
      each a title, a subline and one figure. The account's Menu carries Past
      activity the same way, as its profile carries Past trips.
    -->
    <UAlert v-if="cardsError" color="error" variant="soft" :title="cardsError" data-testid="dashboard-menu-error" />

    <div v-if="cards.length" class="flex flex-wrap gap-3">
      <DashboardSurface
        v-for="card in cards"
        :key="card.testId"
        as="div"
        :presentation="menu?.presentation ?? dashboardPresentation"
        class="relative flex min-h-46 min-w-min max-w-full flex-[1_1_160px] flex-col gap-1"
        :data-testid="card.testId"
      >
        <NuxtLink :to="card.to" prefetch-on="interaction" class="font-semibold after:absolute after:inset-0 after:rounded-2xl">{{ card.label }}</NuxtLink>
        <p class="mt-1 text-sm text-muted">{{ card.subline }}</p>
        <p v-if="card.figure" class="mt-auto break-normal font-semibold tracking-tight text-highlighted" :style="{ fontSize: `${(menu?.presentation ?? dashboardPresentation).value_size}px` }">{{ card.figure }}</p>
        <!-- Airbnb stacks the listings' photos in the card's corner; the organization's places, or the account's past visits. -->
        <span v-if="card.photos.length" class="mt-auto flex items-center">
          <img v-for="(photo, index) in card.photos.slice(0, 3)" :key="photo" :src="photo" alt="" class="size-12 rounded-xl border-2 border-elevated object-cover" :class="index ? '-ml-3' : ''">
          <span v-if="card.photos.length > 3" class="-ml-3 flex size-12 items-center justify-center rounded-xl border-2 border-elevated bg-default text-sm font-semibold text-highlighted">+{{ card.photos.length - 3 }}</span>
        </span>
        <!-- The year's months as Earnings draws them: one column each, its sources stacked in steps of the accent. -->
        <div v-else-if="card.months.length" class="mt-auto flex h-10 items-end gap-1" aria-hidden="true" :style="{ '--earnings-accent': (menu?.presentation ?? dashboardPresentation).light.accent, '--earnings-accent-dark': (menu?.presentation ?? dashboardPresentation).dark.accent }">
          <span v-for="row in card.months" :key="row.month" class="flex h-full min-w-0 flex-1 flex-col justify-end">
            <span class="earnings-stack flex flex-col-reverse overflow-hidden rounded-t-sm" :style="{ height: `${Math.max(1, kept(row) / Math.max(1, ...card.months.map(kept)) * 100)}%` }">
              <span v-for="part in earningsParts(row).filter(part => part.amount > 0)" :key="part.key" class="earnings-part w-full shrink-0" :style="{ height: `${part.amount / Math.max(1, kept(row)) * 100}%`, '--earnings-tint': `${earningsSourceTint(part.key) ?? 100}%` }" />
            </span>
          </span>
        </div>
        <img v-else-if="card.illustration" :src="card.illustration" alt="" width="48" height="48" class="mt-auto size-12 object-contain" decoding="async">
      </DashboardSurface>
    </div>

    <NuxtLink
      v-if="menu?.primary_action?.to"
      :to="menu.primary_action.to"
      data-testid="dashboard-menu-add-listing"
      class="flex items-center gap-4 rounded-2xl bg-elevated p-5 text-highlighted transition-colors hover:bg-accented focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-highlighted"
    >
      <img src="/images/offers/create-listing.webp" alt="" width="64" height="64" class="size-16 shrink-0 object-contain" decoding="async">
      <span class="min-w-0">
        <span class="block font-semibold">{{ menu.primary_action.label }}</span>
        <span class="block text-sm text-muted">{{ menu.primary_action.detail }}</span>
      </span>
    </NuxtLink>

    <!-- The first plan capability the business can add. -->
    <OfferCard v-if="offer" :offer="offer" :summary="menu?.promo?.summary" :to="menu?.promo?.to" />

    <!-- PWA install banner: shown only on browsers offering an install prompt -->
    <div
      v-if="canInstall"
      class="flex items-center justify-between gap-4 rounded-2xl bg-elevated p-5 sm:p-6"
      data-testid="pwa-install-banner"
    >
      <div class="flex min-w-0 items-center gap-4">
        <img src="/images/website/storefront.webp" alt="" width="48" height="48" class="size-12 shrink-0 object-contain" decoding="async">
        <div class="min-w-0">
          <p class="text-base font-semibold text-highlighted">{{ $t('cms.install_blawby_app') }}</p>
          <p class="mt-0.5 text-sm text-muted">{{ $t('cms.add_to_home_screen_for_full_screen_access') }}</p>
        </div>
      </div>
      <UButton
        size="md"
        color="neutral"
        variant="solid"
        :label="$t('cms.install')"
        data-testid="pwa-install-button"
        @click="promptInstall"
      />
    </div>

    <EditorNavigationList :groups="groups" :active-item="activeItem" @act="onAct" />

    <UFormField :label="t('legal.language')" name="dashboard-language">
      <USelect
        :model-value="locale"
        :items="locales"
        value-key="code"
        label-key="name"
        :aria-label="t('legal.language')"
        class="w-full"
        data-testid="dashboard-language"
        @update:model-value="setLocale"
      />
    </UFormField>
  </div>
</template>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { earningsParts, earningsSourceTint, type EarningsMonth } from '~/shared/earnings-display'
import EditorNavigationList from '~/components/dashboard/EditorNavigationList.vue'
import OfferCard from '~/components/dashboard/OfferCard.vue'
import { offer as canonicalOffer, type OfferId } from '~/shared/offers'
import { isAccountActivityResponse, type AccountActivityResponse } from '~/shared/account-activity'
import { readActiveWebsiteDraft } from '~/composables/useOnboardingDraft'
const { locale: registryLocale } = useI18n()


// Rendered by both the desktop slideover and the mobile menu page, off one
// model, so the two surfaces cannot show different menus.
const { scopeModel, logOut, personal, organization } = useDashboardMenu()
const { t, locale, locales, setLocale } = useI18n()
const { canInstall, promptInstall } = usePwaInstall()
// The shell's organization, whichever route it is drawn on — Account settings included.
const orgBase = computed(() => organization.value ? `/dashboard/${encodeURIComponent(organization.value.slug)}` : null)
const inOrganization = computed(() => Boolean(orgBase.value))
const setup = useAsyncData('personal-menu-website-setup', () => readActiveWebsiteDraft(), { enabled: personal })
const resumeAction = computed(() => setup.data.value?.resume_action)
const organizationSettings = useOrganizationSettingsNavigation(organization, scopeModel, resumeAction)
const { groups, activeItem } = organizationSettings
await Promise.all([organizationSettings.ready, setup])
// Menu cards, ratings and chart context arrive in one authorized D1 batch.
const { menu: menuData, menuStatus, error: menuError } = organizationSettings
const menu = computed(() => !personal.value && menuStatus.value === 'success'
  && menuData.value?.organizationId === organization.value?.id ? menuData.value : undefined)
const offer = computed(() => menu.value?.promo ? canonicalOffer(menu.value.promo.id as OfferId, registryLocale.value) : null)
const { data: activity, error: activityError } = await useAsyncData(
  () => `menu-activity:${personal.value}`,
  async () => personal.value ? await applicationFetch<AccountActivityResponse>('/api/account', { validate: isAccountActivityResponse }) : null,
)
// A card whose figure or photos could not be read says so, never an empty card standing in for one.
const cardsError = computed(() => {
  const error = organizationSettings.error.value ?? setup.error.value ?? menuError.value ?? activityError.value
  return error ? getErrorMessage(error, t('cms.the_menu_could_not_be_loaded_91ed9d')) : null
})
const visitPhotos = computed(() => (activity.value?.activities ?? []).filter(item => item.image_url && (item.status === 'cancelled' || (item.ends_at && Date.parse(item.ends_at) < Date.now()) || item.kind === 'payment')).map(item => item.image_url as string))
const kept = (row: EarningsMonth) => earningsParts(row).filter(part => part.amount > 0).reduce((sum, part) => sum + part.amount, 0)
const cards = computed(() => personal.value
  ? [
      { to: '/dashboard/account/activity', label: t('cms.past_activity'), subline: t('cms.visits_and_purchases'), illustration: '/images/empty-states/collections.webp', figure: '', photos: visitPhotos.value, months: [] as EarningsMonth[], testId: 'dashboard-menu-past-activity' },
      { to: '/dashboard/account/profile/payments', label: t('cms.payments'), subline: t('cms.payments_and_refunds'), illustration: '/images/empty-states/payments.webp', figure: '', photos: [] as string[], months: [] as EarningsMonth[], testId: 'dashboard-menu-payments' },
    ]
  : inOrganization.value
    ? (menu.value?.cards ?? []).map(card => ({ to: `${orgBase.value}/${card.id}`, label: card.title, subline: card.detail, illustration: null, figure: card.value, photos: card.photos, months: card.months, testId: `dashboard-menu-${card.id}` }))
    : [])

// Airbnb's "Switch to hosting" / "Switch to travelling" is a row above Log out, not a picker.
function onAct(id: string) {
  if (id === 'log-out') void logOut()
  // Personal is the one peer without an organization id.
  if (id === 'switch-personal') scopeModel.value?.peers.find(peer => !peer.id)?.onSelect?.()
  if (id === 'switch-organization') scopeModel.value?.peers.find(peer => peer.id)?.onSelect?.()
}


</script>
