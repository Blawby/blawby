<template>
  <DashboardIndexPanel v-if="isNew" id="product" :title="pageTitle" column="reading">
    <UAlert v-if="saveError || photoError" class="mb-6" color="error" variant="soft" :description="saveError || photoError || ''" />
    <fieldset :disabled="saving || creationSubmitted" class="w-full space-y-8" data-testid="product-create-form">
      <UFormField v-if="!suppliedKind" :label="$t('cms.type')" required>
        <URadioGroup v-model="creationKind" :items="creationKinds" variant="card" indicator="hidden" />
      </UFormField>
      <template v-if="form.kind">
        <UFormField v-if="form.kind === 'stay'" :label="$t('cms.location')" required>
          <p v-if="locationsError" role="alert" class="text-error">{{ getErrorMessage(locationsError, $t('cms.locations_could_not_be_loaded')) }}</p>
          <USelect v-else v-model="form.stay_location_id" :items="creationLocations" :placeholder="$t('cms.choose_a_location')" class="w-full" />
          <div v-if="creationHomeLocation" class="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-muted">
            <span v-if="creationHomeLocation.address">{{ formatPostalAddress(creationHomeLocation.address) }}</span>
            <NuxtLink
              :to="creationHomeAddressPath"
              class="underline underline-offset-4"
            >{{ creationHomeLocation.address ? $t('cms.edit_address') : $t('cms.add_address') }}</NuxtLink>
          </div>
        </UFormField>
        <template v-if="form.kind !== 'service'">
          <DashboardCoverPhotoField v-if="!creationSubmitted" :organization-id="organizationId" :location-id="locationId" :model-value="form.image_asset_id" :preview-url="creationPhoto?.public_url" :preview-alt="form.name" :title="$t('cms.value_1_photo', { value_1: itemLabel })" testid="product-create-photo" @change="selectCreationPhoto" />
          <img v-else-if="creationPhoto?.public_url" :src="creationPhoto.public_url" :alt="form.name" class="aspect-[4/3] w-full rounded-xl object-cover">
        </template>
        <UFormField v-if="form.kind === 'stay'" :label="$t('cms.internal_name')" :description="$t('cms.a_short_name_for_your_team')" required>
          <UInput v-model="form.internal_name" :aria-label="$t('cms.internal_name')" :maxlength="PRODUCT_LIMITS.name" class="w-full" />
        </UFormField>
        <UFormField :label="form.kind === 'stay' ? $t('cms.listing_title') : $t('cms.name')" required>
          <UInput v-model="form.name" :aria-label="form.kind === 'stay' ? $t('cms.listing_title') : $t('cms.name')" :maxlength="PRODUCT_LIMITS.name" class="w-full" data-testid="product-create-name" />
        </UFormField>
        <UFormField :label="creationDescriptionLabel" :hint="$t('cms.optional')">
          <UTextarea v-model="form.description" :aria-label="creationDescriptionLabel" :maxlength="PRODUCT_LIMITS.description" :rows="4" autoresize variant="none" class="w-full" :ui="{ base: 'resize-none' }" />
        </UFormField>
        <UFormField :label="`${form.kind === 'stay' ? $t('cms.nightly_price') : form.kind === 'service' ? $t('cms.consultation_price') : $t('cms.price')} (${currency})`" :hint="$t('cms.optional')" :error="creationPriceError || undefined">
          <UInput v-model="creationPrice" inputmode="decimal" class="w-full" data-testid="product-create-price" />
        </UFormField>
        <UCollapsible v-if="form.kind === 'service' && !creationSubmitted" class="space-y-4">
          <UButton :label="$t('cms.add_a_photo')" icon="i-lucide-image-plus" color="neutral" variant="ghost" />
          <template #content>
            <DashboardCoverPhotoField :organization-id="organizationId" :location-id="locationId" :model-value="form.image_asset_id" :preview-url="creationPhoto?.public_url" :preview-alt="form.name" :title="$t('cms.practice_area_photo')" testid="product-create-photo" @change="selectCreationPhoto" />
          </template>
        </UCollapsible>
        <template v-if="form.kind === 'stay'">
          <UFormField :label="$t('cms.looked_after_by')" required>
            <p v-if="schedulingMembersError" role="alert" class="text-error">{{ getErrorMessage(schedulingMembersError, $t('cms.team_members_could_not_be_loaded')) }}</p>
            <USelect v-else v-model="stayMemberChoice" :items="creationMembers" :placeholder="$t('cms.choose_a_team_member')" class="w-full" />
          </UFormField>
          <div class="grid gap-6 sm:grid-cols-2">
            <UFormField :label="$t('cms.check_in_from')"><UInput v-model="form.check_in_time" type="time" class="w-full" /></UFormField>
            <UFormField :label="$t('cms.check_in_until')"><StayCheckInEndSelect v-model="form.check_in_end_time" /></UFormField>
            <UFormField :label="$t('cms.checkout_by')"><UInput v-model="form.check_out_time" type="time" class="w-full" /></UFormField>
            <UFormField :label="$t('cms.sleeps')" required><UInput v-model="form.max_guests" inputmode="numeric" pattern="[0-9]*" class="w-full" /></UFormField>
            <UFormField :label="$t('cms.default_minimum_nights')" required><UInput v-model="form.min_nights" inputmode="numeric" pattern="[0-9]*" class="w-full" /></UFormField>
          </div>
        </template>
      </template>
    </fieldset>
    <template #footer>
      <DashboardPanelFooter :save-label="saveLabel" :loading="saving" :disabled="saveDisabled" @cancel="cancelCreation" @save="save()" />
    </template>
  </DashboardIndexPanel>
  <DashboardIndexPanel
    v-else
    id="product"
    :title="stayEditor ? $t('cms.listing_editor') : offeringScreen?.title ?? pageTitle"
    :auto-open="autoOpenTarget"
    :paired-size="summaryCards ? 39 : undefined"
    :footer-class="summaryCards ? 'pointer-events-none absolute inset-x-0 bottom-6 border-0 py-0' : undefined"
  >
    <template v-if="product && canPreview" #right>
      <DashboardResourceLocalization
      :organization-id="organizationId"
      resource-type="product"
      :resource-id="productId"
      :resource-label="product.name"
      :fields="productLocalizationFields"
      :load-values="loadProductLocalization"
      :save-values="saveProductLocalization"
      :language-settings-path="organizationLocalizationSettingsPath"
      />
    </template>

    <DashboardEmptyState
      v-if="loadError"
      :failure="loadFailure || loadError"
      :title="$t('cms.value_1_could_not_be_loaded', { value_1: itemLabel })"
      :description="loadError"
    />
    <UTabs
      v-if="stayEditor && !loadError"
      :model-value="arrivalTab ? 'arrival' : 'space'"
      :items="[{ label: $t('cms.your_space'), value: 'space', disabled: saving }, { label: $t('cms.arrival_guide'), value: 'arrival', disabled: saving }]"
      :content="false"
      color="neutral"
      variant="pill"
      class="mb-10 w-full"
      :ui="{ list: 'rounded-full bg-muted p-1', trigger: 'h-10 grow basis-0 rounded-full text-sm font-semibold data-[state=active]:text-highlighted', indicator: 'inset-y-1 rounded-full bg-default shadow-sm' }"
      :aria-label="$t('cms.listing_editor_sections')"
      @update:model-value="changeStayTab"
    />
    <UAlert v-if="arrivalTab && arrivalError" class="mb-6" color="error" variant="soft" icon="i-lucide-triangle-alert" :title="$t('cms.arrival_guide_could_not_be_loaded')" :description="arrivalError" />
    <DashboardContentLoading v-if="arrivalTab && !arrivalHome && !arrivalError" :label="$t('cms.loading_arrival_guide')" />
    <!-- What this home costs on the plan, from the quote the write is decided by: included, billed, or past what Basic includes. -->
    <DashboardContentLoading v-if="homeQuotePending" :label="$t('cms.loading_home_cost')" />
    <UAlert v-else-if="homeQuoteError" class="mb-6 w-full" color="error" variant="soft" icon="i-lucide-triangle-alert" :description="getErrorMessage(homeQuoteError, $t('cms.the_plan_could_not_be_read'))" />
    <p v-else-if="homeBilling" data-testid="home-billing-line" class="mb-6 w-full text-sm text-muted">
      {{ homeBilling.text }}
      <NuxtLink v-if="homeBilling.billing" :to="homeBilling.billing" class="font-medium text-highlighted underline">{{ $t('cms.plan_and_billing') }}</NuxtLink>
    </p>
    <EditorNavigationList
      v-if="!loadError && (!arrivalTab || (arrivalHome && !arrivalError))"
      :groups="navigationGroups"
      :active-item="activeNavigationItem"
      :variant="summaryCards ? 'cards' : 'rows'"
      :class="summaryCards ? 'w-full pb-24' : undefined"
      :data-testid="stayEditor ? 'stay-editor-cards' : dishEditor ? 'dish-editor-cards' : experienceEditor ? 'experience-editor-cards' : legalEditor ? 'legal-editor-cards' : undefined"
    >
      <template v-if="summaryCards" #summary="{ item }">
        <span v-if="arrivalTab && item.id === 'arrival-time'" class="grid grid-cols-2 gap-4 text-base">
          <span class="block border-r border-default pr-4"><span class="block font-medium text-highlighted">{{ $t('cms.check_in') }}</span><span class="mt-1 block">{{ product?.stay ? stayCheckInWindow(product.stay.check_in_time, product.stay.check_in_end_time) : '' }}</span></span>
          <span class="block"><span class="block font-medium text-highlighted">{{ $t('cms.checkout') }}</span><span class="mt-1 block">{{ product?.stay?.check_out_time ?? $t('cms.not_set') }}</span></span>
        </span>
        <span v-else-if="item.id === 'name'" class="block text-xl font-medium leading-snug text-highlighted">{{ item.summary }}</span>
        <template v-else-if="stayEditor && item.id === 'photo'">
          <span class="sr-only">{{ item.summary }}</span>
          <span v-if="stayPhotos.length" class="relative mt-6 block h-44" aria-hidden="true">
            <img
              v-for="(photo, index) in stayPhotos.slice(0, 3)"
              :key="photo"
              :src="photo"
              alt=""
              class="absolute left-1/2 top-0 h-44 w-36 rounded-3xl object-cover"
              :class="index === 0 ? 'z-20 -translate-x-1/2' : index === 1 ? 'z-10 -translate-x-[90%] rotate-[-5deg] scale-90' : 'z-0 -translate-x-[10%] rotate-[5deg] scale-90'"
            >
            <span class="absolute left-1/2 top-3 z-30 -translate-x-1/2 rounded-full bg-default px-3 py-1 text-xs text-highlighted">{{ photoAssets.length }} {{ photoAssets.length === 1 ? $t('cms.photo_55c64d') : $t('cms.photos') }}</span>
          </span>
          <span v-else class="mt-6 flex flex-col items-center gap-3 rounded-xl bg-muted px-4 py-8 text-sm">
            <i18n-t keypath="cms.content_1_add_your_first_photo" scope="global"><template #content_1><UIcon name="i-lucide-image-plus" class="size-8 text-dimmed" aria-hidden="true" /></template></i18n-t> </span>
        </template>
        <span v-else-if="!stayEditor && item.icon" class="flex items-start gap-3">
          <UIcon :name="item.icon" class="size-6 shrink-0" aria-hidden="true" />
          <span class="whitespace-pre-line break-words">{{ item.summary }}</span>
        </span>
        <span v-else-if="item.id === 'amenities' && stayAmenityPreview.length" class="mt-3 block space-y-2 text-sm text-highlighted">
          <span v-for="amenity in stayAmenityPreview.slice(0, 3)" :key="amenity.code" class="flex items-center gap-3">
            <UIcon :name="amenity.icon" class="size-6 shrink-0" aria-hidden="true" />
            {{ amenity.label }}
          </span>
          <span v-if="stayAmenityPreview.length > 3" class="block pt-3 text-muted">{{ $t('cms.value_1_more', { value_1: stayAmenityPreview.length - 3 }) }}</span>
        </span>
        <span v-else-if="item.id === 'cancellation'" class="block space-y-2">
          <span class="block">{{ item.summary }}{{ product?.stay?.cancellation_policy ? $t('cms.for_short_term_stays') : '' }}</span>
          <span v-if="product?.stay?.long_term_cancellation_policy" class="block">{{ $t('cms.value_1_for_long_term_stays', { value_1: stayLongTermCancellationPolicies(locale)[product.stay.long_term_cancellation_policy].label }) }}</span>
        </span>
        <span v-else :class="arrivalTab || !stayEditor ? 'line-clamp-4 whitespace-pre-line break-words' : item.id === 'description' ? 'line-clamp-4' : undefined">{{ item.summary }}</span>
      </template>
    </EditorNavigationList>
    <UDropdownMenu v-if="additionalDetails.length && !loadError" :items="additionalDetails">
      <UButton :label="$t('cms.add_detail')" icon="i-lucide-plus" color="neutral" variant="ghost" class="mt-6" :disabled="saving" />
    </UDropdownMenu>
    <template v-if="summaryCards && (arrivalTab ? arrivalHome && !arrivalError : canPreview)" #footer>
      <div class="flex justify-center">
        <UButton ref="previewButton" :to="previewPath" :label="$t('cms.view')" icon="i-lucide-eye" color="neutral" class="pointer-events-auto h-12 rounded-full px-6 shadow-lg" :disabled="saving" />
      </div>
    </template>
  </DashboardIndexPanel>
  <DashboardContentPreview
    v-model:open="previewOpen"
    :title="previewTitle"
    :content-title="product?.name ?? ''"
    :src="arrivalTab ? null : productPreviewUrl"
    :viewport="previewViewport"
    :public-url="arrivalTab ? null : previewPublicUrl"
    :error="previewFailure"
    @update:viewport="changePreviewViewport"
    @after:leave="restorePreviewFocus"
  >
    <template v-if="arrivalTab" #default>
      <UAlert v-if="previewFailure" color="error" variant="soft" :title="$t('cms.arrival_guide_could_not_be_opened')" :description="previewFailure" class="m-6" />
      <DashboardContentLoading v-else-if="!arrivalHome" :label="$t('cms.loading_arrival_guide')" />
      <div v-else class="h-full overflow-auto">
        <div class="mx-auto w-full space-y-10 p-6" :class="previewViewport === 'mobile' ? 'max-w-[390px]' : 'max-w-3xl'" data-testid="arrival-guide-preview">
          <p class="text-sm text-muted">{{ $t('cms.private_preview_for_your_team') }}</p>
          <section>
            <h2 class="text-xl font-medium text-highlighted">{{ $t('cms.check_in_checkout') }}</h2>
            <dl class="mt-4 grid grid-cols-2 gap-6">
              <div><dt class="text-sm text-muted">{{ $t('cms.check_in') }}</dt><dd class="mt-1 text-base text-highlighted">{{ product?.stay ? stayCheckInWindow(product.stay.check_in_time, product.stay.check_in_end_time) : '' }}</dd></div>
              <div><dt class="text-sm text-muted">{{ $t('cms.checkout_by') }}</dt><dd class="mt-1 text-base text-highlighted">{{ product?.stay?.check_out_time ?? $t('cms.not_set') }}</dd></div>
            </dl>
          </section>
          <StayArrivalGuideView :guide="arrivalHome" :rules="savedHouseRules" :safety="arrivalSafety" />
        </div>
      </div>
    </template>
    <template v-else-if="previewNeedsLocation" #default>
      <div class="mx-auto w-full max-w-2xl p-6">
        <h2 class="mb-8 text-2xl font-semibold text-highlighted">{{ $t('cms.choose_a_location_to_preview') }}</h2>
        <UAlert v-if="locationsError" color="error" :description="getErrorMessage(locationsError, $t('cms.locations_could_not_be_loaded'))" />
        <DashboardContentLoading v-else-if="locationsPending" :label="$t('cms.loading_locations')" />
        <EditorNavigationList v-else-if="previewLocationChoices[0]?.items.length" :groups="previewLocationChoices" />
        <DashboardEmptyState v-else illustration="/images/empty-states/locations.webp" :title="$t('cms.this_dish_has_no_locations')" :description="$t('cms.add_the_dish_to_a_location_to_preview_its_menu_page')" :actions="[{ label: $t('cms.locations'), to: sectionPath('locations'), color: 'neutral' }]" />
      </div>
    </template>
  </DashboardContentPreview>
</template>

<script lang="ts">
import { h, resolveComponent, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type { Collection, Product } from '~/server/types/products'
import { dashboardDocumentReferenceSchema, type DashboardDocumentLink } from '~/shared/dashboard-presentation'
import { AIRBNB_ASSISTANT_LINKS, AIRBNB_ASSISTANTS, isCatalogScreenDocument, type AirbnbAssistant, type AirbnbOnlyField, type CatalogScreen, type CatalogScreenDocument } from '~/shared/catalog-screen'
import type { StayAmenity, StayAmenityAnswer, StayCancellationPolicy, StayListingType, StayLongTermCancellationPolicy, StayPropertySizeUnit, StayPropertyType, StayPropertyTypeGroup } from '~/shared/stay-listing'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import type { GalleryMediaItem } from '~/components/dashboard/DashboardMediaGalleryField.vue'
import type { StayArrivalGuide, StayArrivalField } from '~/shared/stay-arrival'
import type { StaySafetySection } from '~/shared/stay-safety'
import type { StayPhotoRoom, StayPhotoRoomType } from '~/shared/stay-photos'
import type { StayRoomAccessibility, StayHomeAccessibility } from '~/shared/stay-accessibility'
import type { VerticalCopy } from '~/utils/vertical-copy'
import { formQuestionsSummary, type FormQuestionWrite } from '~/utils/form-question-editing'
import { formatTime, MINUTE_TIME_PATTERN } from '~/utils/timezone'

export const SECTION_KEYS = [
  'photo', 'kind', 'name', 'internal-name', 'price', 'description', 'page', 'order-url', 'attributes', 'publication', 'booking', 'locations', 'collections',
  'options', 'shipping', 'guests', 'security-deposit', 'availability', 'arrival-time', 'directions', 'check-in-method', 'wifi', 'house-manual', 'house-rules', 'checkout-instructions', 'turnover-checklist', 'property-type', 'rooms', 'amenities', 'accessibility', 'cancellation', 'team', 'guest-safety', 'location', 'questions',
] as const
export type SectionKey = typeof SECTION_KEYS[number]
export type BookingConcern = 'enabled' | 'duration' | 'seatings' | 'capacity' | 'party' | 'guest-terms' | 'confirmation' | 'notice' | 'payment' | 'location' | 'assignment' | number
export type ProductConcern = BookingConcern | 'publication-visibility' | 'publication-availability' | 'house-rules' | 'additional-rules' | 'arrival-time' | StaySafetySection

/** Where the product is offered and shown, per location, as its Locations leaf edits it. */
export interface ProductLocationDraft { active: boolean; published: boolean }

/** One weekly start time as its leaf edits it. */
export interface ScheduleSlotDraft { weekday: number; start_time: string }
type SavedRule = { weekday: number; start_time: string }
const ruleDraft = (rule: SavedRule): ScheduleSlotDraft => ({ weekday: rule.weekday, start_time: rule.start_time.slice(0, 5) })
const ruleWrite = (slot: ScheduleSlotDraft) => ({ weekday: slot.weekday, start_time: slot.start_time.trim() })
export function scheduleSlotValid(slot: ScheduleSlotDraft): boolean {
  return MINUTE_TIME_PATTERN.test(slot.start_time.trim())
}
/** A table's seatings: from each opening, every interval of 5 to 1440 minutes. */
export function seatingIntervalValid(value: string): boolean {
  const interval = Number(value)
  return Boolean(value.trim()) && Number.isSafeInteger(interval) && interval >= 5 && interval <= 1440
}

export interface VariantDraft {
  id: string
  name: string
  /** Restated on save: a submitted variant is its complete state. */
  sku: string | null
  active: boolean
  sort_order: number
  price_major: string
  /** The amount this box held when the product was loaded. */
  loaded_price_major: string
  /** How the amount is charged: once, or again every period for a membership (#1907). */
  billing: PriceBilling
  loaded_billing: PriceBilling
  /** Every offer this variant already has, kept whole so an edit here cannot retire the others. */
  prices: Price[]
}

/** The editable shape of one product, as its leaves bind to it. */
export interface ProductForm {
  internal_name: string
  kind: ProductKind | ''
  name: string
  description: string
  order_url: string
  variants: VariantDraft[]
  details: Record<string, ProductDetailValue>
  active: boolean
  published: boolean
  /** Keyed by location id; a location the product is not offered at has no entry. */
  locations: Record<string, ProductLocationDraft>
  collection_ids: string[]
  bookable: boolean
  booking_duration: string
  /** A table's minutes between seatings through its location's hours. */
  seating_interval: string
  booking_capacity: string
  confirmation_mode: 'instant' | 'review'
  /** null: no notice. */
  advance_notice_minutes: number | null
  scheduling_mode: 'business' | 'provider'
  /** null: the business schedule rather than a member. */
  assigned_member_id: string | null
  online_payment_required: boolean
  /** What an online payment is charged for: each guest, or the booking (a table's deposit). */
  payment_basis: 'per_guest' | 'per_booking'
  /** The smallest party that pays online; empty is every party. */
  payment_min_party_size: string
  /** A deposit toward the price taken online instead of the whole price (#2179): its amount in the site's currency (empty for the whole price), what it is charged for, and whether a guest's cancellation keeps it. */
  prepayment_major: string
  prepayment_basis: 'per_guest' | 'per_booking'
  prepayment_refundable: boolean
  /** The smallest and largest party one booking takes; empty does not limit it. */
  party_size_min: string
  party_size_max: string
  /** The youngest guest admitted; empty states none. */
  minimum_guest_age: string
  accessibility_contact_required: boolean
  /** The refundable deposit each new booking asks for, in the site's currency; empty asks for none (#1908). */
  deposit_major: string
  /** Held online: booked in the provider's working hours rather than weekly times at a location. */
  held_online: boolean
  image_asset_id: string | null
  /** A place to stay's one location, fixed once it is created, and its stay settings. */
  stay_location_id: string
  check_in_time: string
  /** The end of the check-in window; empty is a flexible end. */
  check_in_end_time: string
  check_out_time: string
  max_guests: string
  min_nights: string
  weekend_price_major: string
  direct_discounts: EditorDiscounts
  /** Null is the home looked after by owners and admins only: no member is assigned. */
  stay_member_id: string | null
  stay_property_type_group: StayPropertyTypeGroup | null
  stay_property_type: StayPropertyType | null
  stay_listing_type: StayListingType | null
  stay_total_floors: string
  stay_listing_floor: string
  stay_year_built: string
  stay_property_size: string
  stay_property_size_unit: StayPropertySizeUnit | null
  stay_bedrooms: string
  stay_beds: string
  stay_bathrooms: string
  stay_amenities: StayAmenity[]
  stay_amenity_answers: StayAmenityAnswer[]
  stay_cancellation_policy: StayCancellationPolicy | null
  stay_long_term_cancellation_policy: StayLongTermCancellationPolicy | null
}

/** The product's draft and what its leaves show or do beside their one field. */
export interface ProductEditor {
  form: ProductForm
  /** The host by its loaded name, or what is missing. */
  assignmentSummary: ComputedRef<string>
  bookingCopy: ComputedRef<VerticalCopy>
  managesCatalog: ComputedRef<boolean>
  product: ComputedRef<Product | null>
  fieldDocuments: ComputedRef<Record<string, CatalogScreenDocument>>
  agreementTemplate: ComputedRef<AgreementTemplateRead | null>
  /** Saved publication state, separate from the visibility leaf's draft. */
  published: ComputedRef<boolean>
  bookingOffering: ComputedRef<boolean>
  itemLabel: ComputedRef<string>
  currency: string
  organizationId: string
  /** The physical location this editor targets, or null for organization and online scopes. */
  locationId: ComputedRef<string | null>
  /** The location the scope names, once the organization's locations have loaded. */
  location: ComputedRef<DashboardLocation | null>
  /** The home's saved location, independent of the catalog's URL scope. */
  stayLocation: ComputedRef<DashboardLocation | null>
  stayLocationError: ComputedRef<string | null>
  organizationLocations: ComputedRef<DashboardLocation[]>
  /** Saved location facts, including inactive places that still own product relationships. */
  allOrganizationLocations: ComputedRef<DashboardLocation[]>
  organizationLocationsError: ComputedRef<string | null>
  /** Every collection the organization has, site-wide and per location. */
  collections: ComputedRef<Collection[]>
  /** A URL beneath this record that keeps its scope. */
  sectionPath: (section: string) => string
  definitions: Ref<ProductDetailField[]>
  isNew: ComputedRef<boolean>
  loadPending: Ref<boolean>
  /** Why the product this route names could not be read; a leaf shows it and offers nothing to edit. */
  loadError: ComputedRef<string | null>
  sectionLabels: Record<SectionKey, string>
  saving: Ref<boolean>
  reload: () => Promise<void>
  saveError: Ref<string | null>
  photoError: Ref<string | null>
  saveLabel: Ref<string>
  saveDisabled: Ref<boolean>
  stayHasNightlyPrice: ComputedRef<boolean>
  stayHostProfilePublished: ComputedRef<boolean>
  homeQuotePending: ComputedRef<boolean>
  homeQuoteError: Readonly<Ref<unknown>>
  propertyTypeErrors: ComputedRef<Record<string, string>>
  setPrimaryImage: (assetId: string | null) => Promise<void>
  /** The photos after the cover, in order, and an empty row while one is being chosen. */
  galleryRows: ComputedRef<GalleryMediaItem[]>
  addGalleryRow: () => void
  setGalleryAsset: (index: number, asset: { asset_id: string } | null) => Promise<void>
  removeGalleryPhoto: (index: number) => Promise<void>
  moveGalleryPhoto: (from: number, to: number) => Promise<void>
  /** The Product's cover and gallery, in the same order guests see them. */
  photoAssets: ComputedRef<Product['gallery']>
  photoRooms: ComputedRef<StayPhotoRoom[]>
  createStayPhotoRoom: (type: StayPhotoRoomType) => Promise<StayPhotoRoom | null>
  updateStayPhotoRoom: (roomId: string, patch: Pick<StayPhotoRoom, 'details_version'> & Partial<Pick<StayPhotoRoom, 'sleeping_arrangements' | 'private_attached_bathroom' | 'amenities'>> & { accessibility?: StayRoomAccessibility }) => Promise<boolean>
  updateStayAccessibility: (answer: StayHomeAccessibility, expectedUpdatedAt: string) => Promise<boolean>
  deleteStayPhotoRoom: (roomId: string) => Promise<boolean>
  moveStayPhotos: (photos: Array<{ photo_id: string; expected_room_id: string | null }>, target: { room_id: string | null } | { new_room_type: StayPhotoRoomType }) => Promise<boolean>
  addStayPhoto: (assetId: string, roomId?: string) => Promise<boolean>
  reorderStayPhotos: (photoIds: string[]) => Promise<boolean>
  describeStayPhoto: (photoId: string, text: string) => Promise<boolean>
  removeStayPhotos: (photoIds: string[]) => Promise<boolean>
  /** Make the page this product owns, when it has none; opening Page content never does. */
  createPage: () => Promise<void>
  setDetail: (definition: ProductDetailField, value: ProductDetailValue) => void
  textValue: (definition: ProductDetailField) => string
  weekdays: ReadonlyArray<{ value: number; label: string }>
  scheduleError: ComputedRef<string | null>
  reloadSchedule: () => Promise<void>
  savedSlotsFor: (weekday: number) => ScheduleSlotDraft[]
  slotsFor: (weekday: number) => ScheduleSlotDraft[]
  addSlot: (weekday: number) => void
  removeSlot: (slot: ScheduleSlotDraft) => void
  revert: (concern?: 'additional-rules' | 'arrival-time' | StaySafetySection) => void
  /**
   * Commit the draft, then close the open leaf. A leaf nested below a section
   * (one amount) names its own parent, so the save
   * lands where its Close would rather than back on the product.
   */
  save: (closeTo?: string, concern?: ProductConcern) => Promise<void>
  /** Private StayHome fields remain outside the public Product and its draft. */
  arrivalHome: ComputedRef<StayArrivalGuide | null>
  arrivalDraft: Ref<StayArrivalGuide | null>
  arrivalError: ComputedRef<string | null>
  arrivalManage: ComputedRef<boolean>
  arrivalChanged: (fields: readonly StayArrivalField[]) => boolean
  /** Re-read the home's staff settings after a write elsewhere, such as its turnover checklist. */
  refreshArrival: () => Promise<void>
  saveArrival: (fields: readonly StayArrivalField[], closeTo?: string) => Promise<void>
  /** Replaces the booking's or the home's questions over the revision last read, then re-reads the product. */
  saveQuestions: (owner: 'booking' | 'stay', questions: readonly FormQuestionWrite[]) => Promise<void>
}

export const productEditorKey = Symbol('product-editor') as InjectionKey<ProductEditor>
</script>

<script setup lang="ts">
import { isAgreementTemplateRead, type AgreementTemplateRead } from '~/shared/agreement-templates'
import { agreementLabel } from '~/shared/agreements'
import { MAX_STAY_NIGHTS, parseStayCalendarRules } from '~/shared/bookings'
import { EDITOR_DISCOUNTS, editorDiscounts, editorPricingRules, type EditorDiscounts } from '~/components/dashboard/stay-editor-discounts'
import { cloneFnJSON, useMediaQuery } from '@vueuse/core'
import EditorNavigationList, { type EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import DashboardResourceLocalization from '~/components/dashboard/DashboardResourceLocalization.vue'
import DashboardCoverPhotoField, { type CoverPhotoAsset } from '~/components/dashboard/DashboardCoverPhotoField.vue'
import StayCheckInEndSelect from '~/components/dashboard/StayCheckInEndSelect.vue'
import DashboardContentPreview from '~/components/dashboard/DashboardContentPreview.vue'
import type { ProductDetailField, ProductDetailKey, ProductDetailValue, ProductKind } from '~/shared/product-details'
import { productDetailFields, PRODUCT_KINDS, productKindLabels, PRODUCT_KIND_ICONS, assertProductKind, productDetailKey, PRICING_NOTE_HANDLE, STAY_DESCRIPTION_DETAIL_KEYS, STAY_HOUSE_RULE_DETAIL_KEYS, STAY_LOCATION_DETAIL_KEYS, isStayFocusedDetail, stayHouseRuleLines } from '~/shared/product-details'
import { STAY_SAFETY_DETAIL_KEYS, staySafetySections, staySafetyLines, staySafetySectionKeys, stayAlarmLines } from '~/shared/stay-safety'
import { isCurrencyCode } from '~/shared/currencies'
import { majorAmountToMinor, minorAmountToMajor, scopedPriceAmountPatch, selectPrice, type Price, type PriceBilling } from '~/shared/prices'
import { MEMBERSHIP_KINDS, offeredPrice } from '~/shared/memberships'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { formatPlanPrice } from '~/shared/billing-model'
import { useHomesQuote } from '~/composables/usePaymentsSettings'
import { formatPostalAddress } from '~/utils/postal-address'
import { isSuccessfulChannelPush, type SuccessfulChannelPush } from '~/shared/channel-push'
import { ApiClientError } from '~/utils/api-clients'
import StayArrivalGuideView from '~/components/booking/StayArrivalGuide.vue'
import { STAY_ARRIVAL_SECTIONS, isStayArrivalGuide, stayCheckInWindow } from '~/shared/stay-arrival'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import type { ProductUpdate } from '~/server/utils/product-management'
import type { AirbnbUnsynced } from '~/server/domain/stays'
import { presentationForProduct } from '~/utils/product-presentation'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { mediaStillUrl, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { getErrorMessage, isNotFoundError } from '~/utils/errors'
import { isNavigationFailure } from 'vue-router'
import { authClient } from '~/lib/auth-client'
import type { organizationRoles } from '~/utils/organization-access'
import { stayHomeAccessibilityDefinitions, isStayHomeAccessibility } from '~/shared/stay-accessibility'
import {
  stayPropertyTypes,
  stayListingTypes,
  stayAmenities,
  STAY_ALARM_AMENITIES,
  stayAmenityAvailability,
  isStayAmenityAnswers,
  stayPropertyTypeGroups,
  stayCancellationPolicies,
  stayLongTermCancellationPolicies,
  NEW_HOME_CANCELLATION_POLICIES,
  stayCheckInMethods,
  isStayPropertyType,
} from '~/shared/stay-listing'
const { t, locale } = useI18n()
const toast = useToast()
const route = useRoute()
const { formatExactDateTime } = useHumanTime()
const router = useRouter()
const dashboardApi = useDashboardApi()
const realtime = useDashboardInvalidations()
const productId = computed(() => String(route.params.product_id ?? ''))
// Catalog's explicit scope. No location is the whole organization: its own
// prices and settings, not whichever location was visited last.
const locationScope = useLocationScope()
// Online is an explicit booking scope, never a physical location or a Price location id.
const locationId = computed(() => locationScope.value === 'online' ? null : locationScope.value)
// A product created from a collection joins it; the URL that opened creation names it.
if (route.query.collection_id !== undefined && (typeof route.query.collection_id !== 'string' || !route.query.collection_id.trim())) throw createError({ statusCode: 400, get statusMessage() { return t('cms.a_menu_section_id_is_required') } })
const createCollectionId = computed(() => typeof route.query.collection_id === 'string' ? route.query.collection_id : null)
const level = useRouteLevel()
/** The record's own URL. It is the route level's, never rebuilt from params. */
const itemPath = level.path
const catalogPath = computed(() => `/dashboard/${String(route.params.org_slug)}/products`)
/**
 * A URL beneath this record. An existing product's sections keep its location
 * scope and nothing else; a product being created keeps the whole creation query,
 * which names its kind and the collection it will join.
 */
function sectionPath(section: string) {
  const query = isNew.value ? route.query : { location_id: locationScope.value ?? undefined, ...(route.query.kind === 'dish' ? { kind: 'dish' } : {}), ...(arrivalTab.value ? { guide: 'arrival' } : {}) }
  return router.resolve({ path: `${itemPath.value}/${section}`, query }).fullPath
}

const organizationId = useDashboardOrganizationId()
const dashboard = useDashboardOrganization()
// The context mints a site-wide preview token. Assigned Product access alone
// does not authorize unpublished content elsewhere in the organization.
const canPreview = computed(() => {
  const role = dashboard.organization.value?.role
  return Boolean(role) && authClient.organization.checkRolePermission({ role: role as keyof typeof organizationRoles, permissions: { content: ['read'] } })
})
const managesCatalog = computed(() => {
  const role = dashboard.organization.value?.role
  return Boolean(role) && authClient.organization.checkRolePermission({ role: role as keyof typeof organizationRoles, permissions: { products: ['update'] } })
})


// The words follow the product's kind: a class is an experience whatever the
// site sells otherwise. Until a kind is loaded or chosen there are no words for
// it, and the screen says only that it is a product.
const presentation = computed(() => {
  const kind = product.value?.kind ?? form.kind
  return kind ? presentationForProduct({ kind: assertProductKind(kind) }, dashboard.organization.value?.theme_id) : null
})
const itemLabel = computed(() => presentation.value?.itemLabel ?? t('cms.product'))
const rawCurrency = dashboard.organization.value?.default_currency
if (!isCurrencyCode(rawCurrency)) throw createError({ statusCode: 500, get statusMessage() { return t('cms.unsupported_organization_currency') } })
const currency = rawCurrency

// ── Which leaf is open ──────────────────────────────────

const sectionLabels: Record<SectionKey, string> = {
  get 'kind'() { return t('cms.type') },
  get 'photo'() { return t('cms.media') },
  get 'name'() { return t('cms.name') },
  get 'internal-name'() { return t('cms.internal_name') },
  get price() { return product.value?.kind === 'service' ? t('cms.consultation_pricing') : t('cms.price') },
  get description() { return product.value?.kind === 'experience' ? t('cms.what_you_ll_do') : product.value?.kind === 'service' ? t('cms.short_description') : t('cms.description') },
  get 'page'() { return t('cms.page_content') },
  get 'questions'() { return t('cms.questions') },
  get 'order-url'() { return product.value?.kind === 'experience' ? t('cms.external_booking_link') : product.value?.kind === 'service' ? t('cms.external_consultation_link') : t('cms.external_link') },
  get attributes() { return product.value?.kind === 'dish' ? t('cms.food_information') : t('cms.details') },
  get 'publication'() { return t('cms.status') },
  get booking() { return product.value?.kind === 'service' ? t('cms_metadata.stay.consultations') : product.value?.kind === 'experience' ? t('cms_metadata.stay.bookings') : t('cms.scheduling') },
  get locations() { return product.value?.kind === 'service' ? t('cms_metadata.menu.offices') : t('cms.locations') },
  get 'guests'() { return t('cms.number_of_guests') },
  get 'security-deposit'() { return t('cms.security_deposit') },
  get 'availability'() { return t('cms.availability') },
  get 'arrival-time'() { return t('cms.check_in_checkout') },
  get 'directions'() { return t('cms.directions') },
  get 'check-in-method'() { return t('cms.check_in_method') },
  get 'wifi'() { return t('cms.wifi_details') },
  get 'house-manual'() { return t('cms.house_manual') },
  get 'house-rules'() { return t('cms.house_rules') },
  get 'guest-safety'() { return t('cms.guest_safety') },
  get 'location'() { return t('cms.location') },
  get 'checkout-instructions'() { return t('cms.checkout_instructions') },
  get 'turnover-checklist'() { return t('cms.turnover_checklist') },
  get 'property-type'() { return t('cms.property_type') },
  get 'rooms'() { return t('cms.rooms_and_beds') },
  get 'amenities'() { return t('cms.amenities') },
  get 'accessibility'() { return t('cms.accessibility_features') },
  get 'cancellation'() { return t('cms.cancellation_policy') },
  get 'team'() { return t('cms.looked_after_by') },
  get 'options'() { return t('cms.options_and_stock') },
  get 'shipping'() { return t('shop.shipping') },
  // Only a product with a kind has collections to choose.
  get collections() {
    if (!presentation.value) throw new Error(t('cms.a_product_has_no_collections_before_its_kind_is_chosen'))
    return product.value?.kind === 'dish' ? t('cms.menu_sections') : presentation.value.collectionGroupLabelPlural
  },
}

const detailKey = computed(() => typeof route.params.definition_id === 'string' ? 'attributes' : level.child.value)
const editorKey = computed<SectionKey>(() => (detailKey.value ?? 'photo') as SectionKey)

const isNew = computed(() => productId.value === 'new')


// ── Load ────────────────────────────────────────────────
const definitions = computed(() => form.kind ? productDetailFields(form.kind, locale.value) : [])
const mainHouseRuleKeys = STAY_HOUSE_RULE_DETAIL_KEYS.filter(key => key !== 'house_rules')
const saveError = ref<string | null>(null)
const photoError = ref<string | null>(null)
const saving = ref(false)

const isOne = (value: unknown): value is { success: true, product: Product } =>
  isRecord(value) && value.success === true && isRecord(value.product) && typeof value.product.id === 'string' && Boolean(value.product.id.trim())
type ProductEditorResponse = { success: true; product: Product; collections: Collection[]; preview_token: string | null; public_url: string | null; public_urls: Record<string, string>; preview_url: string | null; host_profile_published: boolean | null; offering: CatalogScreen | null; field_documents: Record<string, CatalogScreenDocument>; locations: DashboardLocation[]; assigned_member_name: string | null; airbnb_assistants: AirbnbAssistant[] | null }
const isProductRead = (value: unknown): value is ProductEditorResponse =>
  isOne(value) && 'assigned_member_name' in value && (value.assigned_member_name === null || typeof value.assigned_member_name === 'string')
  && 'locations' in value && Array.isArray(value.locations)
  && value.locations.every(location => isRecord(location) && typeof location.id === 'string' && typeof location.slug === 'string')
  && 'field_documents' in value && isRecord(value.field_documents) && Object.values(value.field_documents).every(isCatalogScreenDocument)
  && 'offering' in value && (value.offering === null || isRecord(value.offering) && Array.isArray(value.offering.rows))
  && 'collections' in value && Array.isArray(value.collections)
  && 'preview_token' in value && (value.preview_token === null || typeof value.preview_token === 'string')
  && 'public_url' in value && (value.public_url === null || typeof value.public_url === 'string')
  && 'preview_url' in value && (value.preview_url === null || typeof value.preview_url === 'string')
  && 'host_profile_published' in value && (value.host_profile_published === null || typeof value.host_profile_published === 'boolean')
  && 'public_urls' in value && isRecord(value.public_urls) && Object.values(value.public_urls).every(url => typeof url === 'string')
  && 'airbnb_assistants' in value && (value.airbnb_assistants === null || Array.isArray(value.airbnb_assistants) && value.airbnb_assistants.every(assistant => (AIRBNB_ASSISTANTS as readonly unknown[]).includes(assistant)))
const isAirbnbUnsynced = (value: unknown): value is AirbnbUnsynced =>
  Array.isArray(value) && value.every(entry => isRecord(entry) && typeof entry.field === 'string' && typeof entry.airbnb_url === 'string' && typeof entry.locked === 'boolean')
const isMutation = (value: unknown): value is { success: true; product: ProductUpdate } =>
  isOne(value) && value.success === true && 'channel_push' in value.product && isSuccessfulChannelPush(value.product.channel_push)
  && 'airbnb_unsynced' in value.product && isAirbnbUnsynced(value.product.airbnb_unsynced)
/** Each Airbnb-only field's name in a sentence. */
const AIRBNB_FIELD_LABELS: Record<AirbnbOnlyField, string> = {
  name: 'cms.airbnb_field_name', description: 'cms.airbnb_field_description', photos: 'cms.airbnb_field_photos', amenities: 'cms.airbnb_field_amenities',
  max_guests: 'cms.airbnb_field_max_guests', bedrooms: 'cms.airbnb_field_bedrooms', bathrooms: 'cms.airbnb_field_bathrooms', beds: 'cms.airbnb_field_beds',
  check_in_method: 'cms.airbnb_field_check_in_method', wifi: 'cms.airbnb_field_wifi', directions: 'cms.airbnb_field_directions', house_manual: 'cms.airbnb_field_house_manual',
}
/** ChatGPT's browser extension exposes this image to every page; Claude's names its files by build, so it is not detected. */
const CHATGPT_EXTENSION_IMAGE = 'chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/images/cursor-chat.png'
const computer = useMediaQuery('(min-width: 768px)')
const chatGptExtension = ref(false)
let extensionProbed = false
/** Whether ChatGPT's browser extension is installed: the image loads only where it is. Not loading is the answer "not installed". */
function probeChatGptExtension() {
  if (extensionProbed || !import.meta.client) return
  extensionProbed = true
  const image = new Image()
  image.onload = () => { chatGptExtension.value = true }
  image.src = CHATGPT_EXTENSION_IMAGE
}
/**
 * A save Airbnb does not get from Blawby: on a computer the assistants the signed-in member connected (both when they connected neither)
 * make the change in their browser, or the host makes it on Airbnb with the field's help, unlocking the field first when Airbnb has it locked.
 */
function noteAirbnbUnsynced(entries: AirbnbUnsynced) {
  const first = entries.find(entry => entry.locked) ?? entries[0]
  if (!first) return
  probeChatGptExtension()
  const fields = [...new Set(entries.map(entry => entry.field as AirbnbOnlyField))]
  const named = new Intl.ListFormat(locale.value, { type: 'conjunction' }).format(fields.map(field => t(AIRBNB_FIELD_LABELS[field])))
  // The assistant is given only what this save changed, by the names its airbnb_finish uses, and the business it belongs to,
  // which may not be the one the assistant has selected.
  const prompt = t('cms.finish_on_airbnb_prompt_value_1_value_2', { value_1: `${productId.value} (organization_id ${organizationId})`, value_2: fields.join(', ') })
  const UButton = resolveComponent('UButton')
  const ULink = resolveComponent('ULink')
  const link = (label: string, to: string) => h(ULink, { to, target: '_blank', class: 'underline' }, () => label)
  const notice = { render: () => {
    const assistants = loaded.value?.airbnbAssistants ?? []
    return h('div', { class: 'flex flex-col gap-2' }, [
      h('p', t('cms.blawby_can_t_send_value_1_to_airbnb_directly_your_assistant_can_do_it_for_you_in_your_browser', { value_1: named })),
      first.locked ? h('p', t('cms.airbnb_has_this_locked_unlock_it_in_the_listing_s_preferences_then_make_the_same_change')) : null,
      ...computer.value && assistants.length ? [
        h('div', { class: 'flex flex-wrap gap-2' }, assistants.map(assistant => h(UButton, { key: assistant, size: 'sm', color: 'neutral', variant: 'outline', target: '_blank',
          to: AIRBNB_ASSISTANT_LINKS[assistant].chat + encodeURIComponent(prompt), label: t('cms.update_with_value_1', { value_1: AIRBNB_ASSISTANT_LINKS[assistant].name }) }))),
        h('p', t('cms.review_the_prompt_then_send_it')),
        chatGptExtension.value ? null : h('p', { class: 'flex flex-wrap gap-x-1.5' }, [t('cms.first_time_add_the_chatgpt_or_claude_browser_extension'),
          ...AIRBNB_ASSISTANTS.map(assistant => link(AIRBNB_ASSISTANT_LINKS[assistant].name, AIRBNB_ASSISTANT_LINKS[assistant].extension))]),
      ] : computer.value ? [] : [h('p', t('cms.open_this_on_your_computer_to_update_airbnb'))],
      h('p', { class: 'flex flex-wrap gap-x-3' }, [link(t('cms.or_do_it_yourself_on_airbnb'), first.airbnb_url), first.help_url ? link(t('cms.how_to_do_it'), first.help_url) : null]),
    ])
  } }
  toast.add({ title: t('cms.airbnb_needs_this_change_made_on_their_site'), color: 'warning', duration: 0, description: h(notice) })
}


// The product in this scope, read before the level renders. Keyed by location
// and product, so a scope change reads that location's prices and settings.
type ProductEditorRead = { collections: Collection[]; product: Product; previewToken: string | null; previewUrl: string | null; publicUrl: string | null; publicUrls: Record<string, string>; hostProfilePublished: boolean | null; offering: CatalogScreen | null; field_documents: Record<string, CatalogScreenDocument>; locations: DashboardLocation[]; assignedMemberName: string | null; agreementTemplate: AgreementTemplateRead | null; airbnbAssistants: AirbnbAssistant[] | null } | null
const productContext = computed(() => /\/products\/[^/]+\/agreement(?:\/|$)/.test(route.path) ? 'agreement_template'
  : /\/products\/[^/]+\/collections(?:\/|$)/.test(route.path) ? 'collection_membership' : undefined)
const productReadKey = computed(() => `dashboard-product:${organizationId}:${locationScope.value ?? 'organization'}:${productId.value}:${productContext.value ?? ''}`)
const { data: loaded, error: loadFailure, pending: loadPending, refresh } = await useWebsiteIndexData<ProductEditorRead>(
  productReadKey,
  async (signal): Promise<ProductEditorRead> => {
    if (isNew.value) return null
    const id = locationId.value
    const path = `/api/editor/organizations/${organizationId}${id ? `/locations/${encodeURIComponent(id)}` : ''}/products/${encodeURIComponent(productId.value)}`
    const response = await dashboardApi(path, { validate: isProductRead, signal, query: { editor: '1', include: productContext.value } })
    if (productContext.value === 'agreement_template' && !isAgreementTemplateRead(response)) throw new Error(t('cms.the_agreement_template_context_could_not_be_read'))
    if (locationScope.value === 'online' && !response.product.booking?.held_online) throw createError({ statusCode: 404, get statusMessage() { return t('cms.this_product_is_not_held_online') } })
    return { collections: response.collections, product: response.product, previewToken: response.preview_token, previewUrl: response.preview_url, publicUrl: response.public_url, publicUrls: response.public_urls, hostProfilePublished: response.host_profile_published, offering: response.offering, field_documents: response.field_documents, locations: response.locations, assignedMemberName: response.assigned_member_name, agreementTemplate: isAgreementTemplateRead(response) ? response : null, airbnbAssistants: response.airbnb_assistants }
  },
)

const product = computed(() => loaded.value?.product ?? null)
const fieldDocuments = computed(() => loaded.value?.field_documents ?? {})
const { locations: allOrganizationLocations, error: locationsError, pending: locationsPending } = await useOrganizationLocations({ includeInactive: true, initial: loaded.value?.locations, organization_id: loaded.value?.product.organization_id })
const organizationLocations = computed(() => allOrganizationLocations.value.filter(entry => entry.status === 'active'))
const location = computed(() => allOrganizationLocations.value.find(entry => entry.id === locationId.value) ?? null)
const { priceLabel } = useCatalogPrice(computed(() => priceLocationId()), allOrganizationLocations)

const stayLocation = computed(() => allOrganizationLocations.value.find(entry => entry.id === product.value?.stay?.location_id) ?? null)
const stayLocationError = computed(() => {
  if (!product.value?.stay) return null
  if (locationsError.value) return getErrorMessage(locationsError.value, t('cms.the_listing_s_location_could_not_be_loaded'))
  return !locationsPending.value && !stayLocation.value ? t('cms.the_listing_s_saved_location_could_not_be_found') : null
})
const published = computed(() => product.value?.publications.some(entry => entry.organization_id === organizationId && entry.published) === true)
const bookingOffering = computed(() => Boolean(product.value?.booking) || ['stay', 'experience', 'service', 'table'].includes(product.value?.kind ?? ''))
const collections = computed(() => loaded.value?.collections ?? [])
const stayEditor = computed(() => product.value?.kind === 'stay')
const dishEditor = computed(() => product.value?.kind === 'dish')
const experienceEditor = computed(() => product.value?.kind === 'experience')
const legalEditor = computed(() => product.value?.kind === 'service')
const bookingCopy = computed(() => getVerticalCopy((product.value?.kind ?? form.kind) === 'service' ? 'service' : 'experience', locale.value))
const summaryCards = computed(() => ['stay', 'dish', 'experience', 'service', 'item'].includes(product.value?.kind ?? ''))
const arrivalTab = computed(() => stayEditor.value && (route.query.guide === 'arrival' || (STAY_ARRIVAL_SECTIONS as readonly string[]).includes(detailKey.value ?? '')))
async function changeStayTab(value: string | number) {
  if (saving.value || value === (arrivalTab.value ? 'arrival' : 'space')) return
  revert()
  await router.push(router.resolve({ path: itemPath.value, query: { location_id: locationId.value ?? undefined, ...(value === 'arrival' ? { guide: 'arrival' } : {}) } }).fullPath)
}

// The home's private arrival guide is read only inside its authenticated editor.
// A role without operations access can continue editing the public Product.
const arrivalUrl = () => `/api/dashboard/stay-homes/${encodeURIComponent(productId.value)}`
const isArrivalResponse = (value: unknown): value is { home: StayArrivalGuide & { turnover_checklist_items: number }; manage: boolean } =>
  isRecord(value) && isStayArrivalGuide(value.home) && typeof value.manage === 'boolean' && value.home.product_id === productId.value
    && Number.isSafeInteger((value.home as { turnover_checklist_items?: unknown }).turnover_checklist_items)
const isArrivalMutation = (value: unknown): value is { home: StayArrivalGuide & { turnover_checklist_items: number }; channel_push: SuccessfulChannelPush | null; airbnb_unsynced: AirbnbUnsynced } =>
  isRecord(value) && isStayArrivalGuide(value.home) && value.home.product_id === productId.value && isSuccessfulChannelPush(value.channel_push) && isAirbnbUnsynced(value.airbnb_unsynced)
    && Number.isSafeInteger((value.home as { turnover_checklist_items?: unknown }).turnover_checklist_items)
const arrivalReadKey = computed(() => `dashboard-product-arrival:${organizationId}:${productId.value}:${arrivalTab.value ? 'open' : 'closed'}`)
const { data: arrivalLoaded, error: arrivalFailure, refresh: refreshArrival } = await useWebsiteIndexData(
  arrivalReadKey,
  async () => arrivalTab.value ? await dashboardApi(arrivalUrl(), { validate: isArrivalResponse }) : null,
)
const arrivalHome = computed(() => arrivalLoaded.value?.home ?? null)
const arrivalManage = computed(() => arrivalLoaded.value?.manage === true)
const arrivalError = computed(() => arrivalFailure.value ? getErrorMessage(arrivalFailure.value, t('cms.the_arrival_guide_could_not_be_loaded')) : null)
const arrivalDraft = ref<StayArrivalGuide | null>(null)
function revertArrival() {
  const home = arrivalHome.value
  arrivalDraft.value = home ? { product_id: home.product_id, check_in_method: home.check_in_method, check_in_instructions: home.check_in_instructions, wifi_network: home.wifi_network, wifi_password: home.wifi_password, directions: home.directions, house_manual: home.house_manual, checkout_instructions: home.checkout_instructions.map(instruction => ({ ...instruction })) } : null
}
// A read after a failed write updates saved state without erasing the edits
// being submitted. A confirmed save below, or Cancel, resets the draft.
watch(arrivalHome, () => { if (!saving.value) revertArrival() }, { immediate: true, flush: 'sync' })
function arrivalChanged(fields: readonly StayArrivalField[]) {
  return Boolean(arrivalHome.value && arrivalDraft.value && fields.some(field => JSON.stringify(arrivalHome.value![field]) !== JSON.stringify(arrivalDraft.value![field])))
}
async function saveQuestions(owner: 'booking' | 'stay', questions: readonly FormQuestionWrite[]) {
  const saved = owner === 'booking' ? product.value?.booking : product.value?.stay
  if (!saved) throw new Error(t('cms.read_the_saved_product_before_editing_its_questions'))
  const url = `/api/editor/organizations/${organizationId}/products/${productId.value}`
  const body = { questions, expected_questions_revision: saved.questions_revision }
  if (owner === 'booking') await dashboardApi(`${url}/booking`, { method: 'PUT', body, validate: (value: unknown): value is { success: true } => isRecord(value) && value.success === true })
  else await dashboardApi(url, { method: 'PATCH', body: { stay: body }, validate: isMutation })
  await reload()
}
async function saveArrival(fields: readonly StayArrivalField[], target?: string) {
  if (saving.value) return
  saving.value = true
  saveError.value = null
  try {
    const draft = arrivalDraft.value
    if (!draft || arrivalError.value) throw new Error(t('cms.load_the_arrival_guide_before_saving_it'))
    if (!arrivalManage.value) throw new Error(t('cms.your_role_cannot_edit_this_arrival_guide'))
    const body: Record<string, unknown> = {}
    for (const field of fields) {
      const value = draft[field]
      body[field] = typeof value === 'string' ? (value.trim() ? (field === 'wifi_password' ? value : value.trim()) : null) : value
    }
    try {
      const saved = await dashboardApi(arrivalUrl(), { method: 'PATCH', body, validate: isArrivalMutation })
      arrivalLoaded.value = { home: saved.home, manage: arrivalManage.value }
      noteAirbnbUnsynced(saved.airbnb_unsynced)
      const held = realtime.held.begin(`website:${arrivalReadKey.value}`, businessChanged)
      realtime.held.hold(held, arrivalLoaded.value, Date.now() + 30_000, 16)
    } catch (error) {
      saveError.value = getErrorMessage(error, t('cms.the_arrival_guide_could_not_be_saved'))
      // A failed response may follow a committed write. Show the persisted
      // state again, and retain both failures if that read cannot complete.
      try {
        await refreshArrival()
        if (arrivalFailure.value) throw arrivalFailure.value
      } catch (readError) {
        saveError.value += ` The arrival guide could not be read again: ${getErrorMessage(readError, t('cms.read_failed'))}`
      }
      return
    }
    revertArrival()
    await (target ? navigateTo(target) : level.close())
  } catch (error) {
    saveError.value = getErrorMessage(error, t('cms.the_arrival_guide_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}
const runtimeConfig = useRuntimeConfig()
const previewTitle = computed(() => arrivalTab.value ? t('cms.arrival_guide') : stayEditor.value ? t('cms.listing_preview') : legalEditor.value ? t('cms.legal_services_preview') : t('cms.value_1_preview', { value_1: itemLabel.value }))
const previewLocationId = computed(() => typeof route.query.preview_location_id === 'string' ? route.query.preview_location_id : locationId.value)
const previewPublicUrl = computed(() => dishEditor.value ? previewLocationId.value ? loaded.value?.publicUrls[previewLocationId.value] ?? null : null : loaded.value?.publicUrl ?? null)
const previewNeedsLocation = computed(() => canPreview.value && dishEditor.value && !previewLocationId.value)
const previewLocationChoices = computed<EditorNavigationGroup[]>(() => [{ id: 'preview-locations', items: allOrganizationLocations.value
  .filter(entry => product.value?.locations.some(placement => placement.location_id === entry.id))
  .map(entry => ({ id: entry.id, label: entry.title, get summary() { return entry.status === 'active' ? t('cms.view_the_saved_dish_at_this_location') : t('cms.location_inactive_de72b0') },
    ...(entry.status === 'active' ? { to: router.resolve({ path: route.path, query: { ...route.query, preview_location_id: entry.id } }).fullPath } : {}),
  })),
}])
const productPreviewUrl = computed(() => {
  const row = product.value
  if (row?.kind === 'stay') return loaded.value?.previewUrl ?? null
  const subdomain = dashboard.organization.value?.subdomain
  const token = loaded.value?.previewToken
  if (!row || !summaryCards.value || !subdomain || !token) return null
  const origin = tenantOrganizationOrigin({
    platformDomain: String(runtimeConfig.public.platformDomain),
    freeOrganizationDomain: String(runtimeConfig.public.freeOrganizationDomain),
    subdomain,
  })
  if (!origin) return null
  const target = dishEditor.value ? allOrganizationLocations.value.find(entry => entry.id === previewLocationId.value && entry.status === 'active'
    && row.locations.some(placement => placement.location_id === entry.id)) : null
  if (dishEditor.value && !target) return null
  const path = legalEditor.value ? row.page?.path : presentation.value?.productPath(target?.slug ?? '', row.slug)
  if (!path) return null
  const url = new URL(path, origin)
  url.searchParams.set('preview_token', token)
  if (experienceEditor.value && locationScope.value) url.searchParams.set('location_id', locationScope.value)
  return url.toString()
})
const previewSourceError = computed(() => loadError.value || (!summaryCards.value ? t('cms.this_product_does_not_have_a_preview_here')
  : arrivalTab.value ? arrivalError.value
    : !canPreview.value ? t('cms.your_role_does_not_have_access_to_website_previews')
    : !productPreviewUrl.value ? t('cms.the_saved_page_or_its_selected_location_could_not_be_loaded_for') : ''))
const { previewButton, previewPath, previewOpen, previewViewport, previewFailure, changePreviewViewport, restorePreviewFocus } = useDashboardContentPreview(previewSourceError, ['preview_location_id'])
const photoAssets = computed(() => product.value ? uniqueMediaAssets([...(product.value.image ? [product.value.image] : []), ...product.value.gallery]) : [])
const photoRooms = computed(() => product.value?.stay?.photo_rooms ?? [])
const stayPhotos = computed(() => photoAssets.value.map(mediaStillUrl).filter((url): url is string => Boolean(url)))
const stayAmenityPreview = computed(() => (product.value?.stay?.amenities ?? []).map(code => ({ code, ...stayAmenities(locale.value)[code] })).sort((left, right) => left.label.localeCompare(right.label)))
const savedHouseRules = computed(() => product.value?.kind === 'stay' ? stayHouseRuleLines(product.value.details, value => formatTime(value, locale.value), locale.value) : [])
const arrivalSafety = computed(() => product.value?.stay ? [...staySafetyLines(product.value.details, undefined, locale.value), ...stayAlarmLines(product.value.stay.amenity_answers, product.value.details, undefined, locale.value)] : [])
const savedSafety = computed(() => product.value?.kind === 'stay' ? [
  ...staySafetyLines(product.value.details, { includeNo: true }, locale.value),
  ...stayAlarmLines(product.value.stay!.amenity_answers, product.value.details, undefined, locale.value),
] : [])
/**
 * A place to stay always has its stay settings. Missing or malformed ones are a
 * read that failed, never times and nights to make up.
 */
const stayConfigError = computed(() => {
  const row = product.value
  if (!row || row.kind !== 'stay') return null
  const stay = row.stay
  if (!stay) return t('cms.this_place_to_stay_has_no_stay_settings')
  const invalid = [
    !stay.location_id && 'location',
    !(typeof stay.internal_name === 'string' && stay.internal_name.trim()) && 'internal name',
    stay.check_in_time !== null && !MINUTE_TIME_PATTERN.test(stay.check_in_time) && 'check-in time',
    stay.check_out_time !== null && !MINUTE_TIME_PATTERN.test(stay.check_out_time) && 'checkout time',
    !(Number.isInteger(stay.max_guests) && stay.max_guests >= 1 && stay.max_guests <= 99) && 'sleeps',
    !(Number.isInteger(stay.min_nights) && stay.min_nights >= 1 && stay.min_nights <= MAX_STAY_NIGHTS) && 'minimum nights',
    !Array.isArray(stay.photo_rooms) && 'photo tour',
    !isStayAmenityAnswers(stay.amenity_answers) && 'amenity answers',
    !(Array.isArray(stay.accessibility) && stay.accessibility.length === Object.keys(stayHomeAccessibilityDefinitions(locale.value)).length && stay.accessibility.every((answer, index) => isStayHomeAccessibility(answer) && answer.feature === Object.keys(stayHomeAccessibilityDefinitions(locale.value))[index])) && 'accessibility details',
  ].filter(Boolean)
  return invalid.length ? t('cms.this_place_to_stay_has_invalid_stay_settings_value_1', { value_1: invalid.join(', ') }) : null
})
const loadError = computed(() => (loadFailure.value && !isNotFoundError(loadFailure.value)
  ? getErrorMessage(loadFailure.value, t('cms.failed_to_load_this_value_1', { value_1: itemLabel.value.toLowerCase() }))
  : stayConfigError.value))

const editVersion = ref<string | null>(null)

async function patchProduct(body: Record<string, unknown>, idempotencyKey?: string) {
  return dashboardApi(`/api/editor/organizations/${organizationId}/products/${productId.value}`, {
    method: 'PATCH', body, query: { editor: '1', location_id: locationId.value ?? undefined },
    ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
    validate: (value): value is ProductEditorResponse & { product: ProductUpdate } => isProductRead(value) && isMutation(value),
  })
}

/**
 * A writer's re-read. A save or a photo change has just made this row different
 * from what was loaded; the photo preview and every index summary read
 * `product`, not the form. A failed re-read fails the write that asked for it.
 */
async function reload() {
  const wasStay = product.value?.kind === 'stay'
  await refresh()
  if (loadFailure.value) throw loadFailure.value
  if (product.value) editVersion.value = product.value.updated_at
  if (wasStay !== (product.value?.kind === 'stay')) await dashboard.refresh()
}

// ── The weekly schedule ─────────────────────────────────
const isRuleList = (value: unknown): value is { success: true; rules: SavedRule[] } =>
  isRecord(value) && Array.isArray(value.rules) && value.rules.every(rule => isRecord(rule) && typeof rule.weekday === 'number' && typeof rule.start_time === 'string')
const scheduleUrl = () => `/api/editor/organizations/${organizationId}/products/${productId.value}/availability`
/** Weekly times belong to a location. Online, the provider's working hours are the schedule, so there are none to read. */
const scheduleUnplaced = computed(() => Boolean(product.value?.booking) && !locationId.value && !product.value?.booking?.held_online)
const scheduleReadable = computed(() => detailKey.value === 'booking' && Boolean(product.value?.booking) && Boolean(locationId.value))
// The start times in this scope, read before the level renders, beside the
// product they belong to. A product without a booking calendar, or an online
// one without a time zone, has none; the key says which, so the read follows
// the product into a new scope. Every booking write re-reads it.
const { data: scheduleData, error: scheduleFailure, refresh: refreshSchedule } = await useAsyncData(
  () => `dashboard-product-schedule:${organizationId}:${locationId.value ?? 'online'}:${productId.value}:${scheduleReadable.value ? 'readable' : 'none'}`,
  async () => {
    if (!scheduleReadable.value) return null
    const { rules } = await dashboardApi(scheduleUrl(), { query: { location_id: locationId.value! }, validate: isRuleList })
    return rules.map(ruleDraft)
  },
)
const savedSchedule = computed<ScheduleSlotDraft[]>(() => scheduleData.value ?? [])
const scheduleError = computed(() => scheduleUnplaced.value
  ? t('cms.choose_a_location_for_the_weekly_schedule_before_adding_start_times')
  : scheduleFailure.value ? getErrorMessage(scheduleFailure.value, t('cms.could_not_load_the_weekly_schedule')) : null)
function savedSlotsFor(weekday: number) { return savedSchedule.value.filter(slot => slot.weekday === weekday) }
// The draft the weekday leaves edit, seeded from every read of the schedule.
const schedule = ref<ScheduleSlotDraft[]>([])
watch([scheduleData, scheduleFailure], ([rows, error]) => {
  if (!error) schedule.value = (rows ?? []).map(slot => ({ ...slot }))
}, { immediate: true })
async function reloadSchedule() {
  await refreshSchedule()
  if (scheduleFailure.value) throw scheduleFailure.value
}

// ── The form ────────────────────────────────────────────

if (route.query.kind !== undefined && !PRODUCT_KINDS.includes(route.query.kind as ProductKind)) throw createError({ statusCode: 400, get statusMessage() { return t('cms.unsupported_product_type') } })
const suppliedKind = route.query.kind as ProductKind | undefined
// New entries retain only their caller's exact type, location and menu section.
const creationScope = [suppliedKind ?? '', locationScope.value ?? '', createCollectionId.value ?? ''].map(encodeURIComponent).join(':')
const draftKey = `product-draft:${organizationId}:${productId.value}${isNew.value ? `:${creationScope}` : ''}`
const draft = useState<ProductForm>(draftKey, () => ({
  kind: '',
  name: '', internal_name: '',
  description: '',
  order_url: '',
  variants: [] as VariantDraft[],
  details: {} as Record<string, ProductDetailValue>,
  active: true,
  published: false,
  locations: {} as Record<string, ProductLocationDraft>,
  collection_ids: [] as string[],
  bookable: false,
  booking_duration: '',
  seating_interval: '',
  booking_capacity: '', scheduling_mode: 'business', assigned_member_id: null, confirmation_mode: 'instant', advance_notice_minutes: null, online_payment_required: false, held_online: false,
  payment_basis: 'per_guest', payment_min_party_size: '', prepayment_major: '', prepayment_basis: 'per_booking', prepayment_refundable: true, party_size_min: '', party_size_max: '', minimum_guest_age: '', accessibility_contact_required: false, deposit_major: '',
  image_asset_id: null as string | null,
  // A new place to stay starts from these settings; an existing one is loaded from its own.
  stay_location_id: '', check_in_time: '15:00', check_in_end_time: '', check_out_time: '11:00', max_guests: '', min_nights: '', weekend_price_major: '', direct_discounts: {}, stay_member_id: null,
  stay_property_type_group: null, stay_property_type: null,
  stay_listing_type: null, stay_total_floors: '', stay_listing_floor: '', stay_year_built: '', stay_property_size: '', stay_property_size_unit: null,
  stay_bedrooms: '', stay_beds: '', stay_bathrooms: '',
  stay_amenities: [] as StayAmenity[], stay_amenity_answers: [] as StayAmenityAnswer[], stay_cancellation_policy: NEW_HOME_CANCELLATION_POLICIES.cancellation_policy, stay_long_term_cancellation_policy: NEW_HOME_CANCELLATION_POLICIES.long_term_cancellation_policy,
}))
const form = reactive(draft.value)

// The publication concern reads the quote the activation write requires.
const homeQuoted = computed(() => !isNew.value && product.value?.kind === 'stay' && detailKey.value === 'publication')
const homeLive = computed(() => product.value?.stay?.live === true)
const stayHasNightlyPrice = computed(() => {
  const row = product.value
  if (!row?.stay) return false
  const locationId = row.stay.location_id
  return row.variants.some(variant => variant.active && selectPrice(variant.prices, { currency, location_id: locationId }))
})
const draftStay = computed(() => stayEditor.value && !published.value && !homeLive.value)
const { quote: homeQuote, quoteError: homeQuoteError, quotePending: homeQuotePending } = useHomesQuote(organizationId, () => homeLive.value ? 0 : 1, () => homeQuoted.value && !arrivalTab.value, { document: true })
const homeBilling = computed<{ text: string; billing?: string } | null>(() => {
  if (isNew.value && form.kind === 'stay') return { get text() { return t('cms.a_new_home_is_a_free_draft_until_it_is_published_or') } }
  if (!homeQuoted.value || arrivalTab.value) return null
  const quote = homeQuote.value
  if (!quote) return null
  if (!quote.adding.allowed) return { get text() { return t('cms.basic_includes_value_1_live_value_2_choose_growth_or_business_to', { value_1: quote.homes.included, value_2: quote.homes.included === 1 ? t('cms.home_4ea140') : t('cms.homes_cd6688') }) }, billing: `/dashboard/${String(route.params.org_slug)}/billing` }
  const billed = homeLive.value ? quote.homes.used > quote.homes.included : quote.adding.additional_homes > 0
  if (!billed) return { get text() { return homeLive.value ? t('cms.this_home_is_included_in_basic') : t('cms.published_this_home_is_included_in_basic') } }
  if (!quote.homes.additional_price_minor) return { get text() { return t('cms.this_home_is_not_billed_on_your_current_subscription') } }
  const adds = `${homeLive.value ? 'This home adds' : 'Published, this home adds'} ${formatPlanPrice(quote.homes.additional_price_minor)} per month to your plan`
  // Stripe bills no usage in a free trial: the home is billed from the period that starts when the trial ends.
  if (quote.billing.trial_end) return { get text() { return t('cms.value_1_once_your_free_trial_ends_on_value_2_it_is', { value_1: adds, value_2: formatExactDateTime(quote.billing.trial_end) }) } }
  if (!quote.billing.period_end) throw new Error(t('cms.a_billed_home_has_no_billing_period'))
  return { get text() { return t('cms.value_1_billed_on_your_next_invoice_on_value_2', { value_1: adds, value_2: formatExactDateTime(quote.billing.period_end) }) } }
})
// One explicit creation operation survives a lost response or a failed placement.
const createKeyName = `${draftKey}:idempotency`
const createKey = useState(createKeyName, () => crypto.randomUUID())
if (isNew.value && !form.kind && suppliedKind) form.kind = suppliedKind
const creationSubmitted = useState(`${draftKey}:submitted`, () => false)
const creationPhoto = useState<CoverPhotoAsset | null>(`${draftKey}:photo`, () => null)
const creationPrice = useState(`${draftKey}:price`, () => '')
let commitNavigation = false
let editingCreationAddress = false
onBeforeRouteLeave((to) => {
  if (isNew.value && saving.value && !commitNavigation) return false
  editingCreationAddress = isNew.value && to.path === creationHomeAddressPath.value
})
onBeforeRouteUpdate((to, from) => !isNew.value || !saving.value || commitNavigation || to.path === from.path
  && JSON.stringify([to.query.kind, to.query.location_id, to.query.collection_id]) === JSON.stringify([from.query.kind, from.query.location_id, from.query.collection_id]))
onUnmounted(() => {
  if (productId.value === 'new' && !creationSubmitted.value && !editingCreationAddress) clearNuxtState([draftKey, createKeyName, `${draftKey}:submitted`, `${draftKey}:photo`, `${draftKey}:price`])
})
const creationKind = computed({ get: () => form.kind || undefined, set: value => { form.kind = value ?? '' } })
const creationKinds = computed(() => (PRODUCT_KINDS.map(value => ({ value, label: productKindLabels(locale.value)[value], icon: PRODUCT_KIND_ICONS[value] }))))
const creationHomeLocation = computed(() => organizationLocations.value.find(location => location.id === form.stay_location_id))
const creationHomeAddressPath = computed(() => creationHomeLocation.value
  ? `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/locations/${encodeURIComponent(creationHomeLocation.value.slug)}/address`
  : undefined)
const creationLocations = computed(() => organizationLocations.value.map(entry => ({ label: entry.title, value: entry.id })))
const creationMembers = computed(() => (schedulingMembers.value?.members ?? []).map(member => ({ label: member.name, value: member.id })))
const stayMemberChoice = computed({ get: () => form.stay_member_id ?? undefined, set: (value: string | undefined) => { form.stay_member_id = value ?? null } })
const creationDescriptionLabel = computed(() => form.kind === 'experience' ? t('cms.what_you_ll_do') : form.kind === 'service' ? t('cms.short_description') : t('cms.description'))
const creationPriceError = computed(() => {
  if (!creationPrice.value.trim()) return null
  try { majorAmountToMinor(creationPrice.value.trim(), currency); return null }
  catch (error) { return getErrorMessage(error, t('cms.enter_a_valid_price')) }
})
function selectCreationPhoto(asset: CoverPhotoAsset | null) {
  if (creationSubmitted.value || saving.value) return
  form.image_asset_id = asset?.asset_id ?? null
  creationPhoto.value = asset
}
async function cancelCreation() {
  if (saving.value) return
  try {
    const result = await navigateTo(level.to.value ?? catalogPath.value)
    if (isNavigationFailure(result)) throw result
  } catch (error) { saveError.value = getErrorMessage(error, t('cms.the_catalog_could_not_be_opened')) }
}


/**
 * The location a price is read and written for: a place to stay is priced at
 * its own location; anything else at the catalog's scope.
 */
function priceLocationId(): string | null {
  return form.kind === 'stay' ? form.stay_location_id || null : locationId.value
}

/** What this location and currency pays for one variant, as a major-unit string. */
/** The offer the price box edits: the one-time price, or a membership's recurring one where a one-time price is not set. */
function variantOffer(variant: Pick<Product['variants'][number], 'prices'>, booked = Boolean(product.value?.booking)): Price | null {
  const selection = { currency, location_id: priceLocationId(), at: new Date().toISOString() }
  return offeredPrice(variant.prices, selection, !booked && (MEMBERSHIP_KINDS as readonly string[]).includes(form.kind))
}
/** The deposit box as minor units: null when empty, undefined when it is not an amount. */
function depositMinor(): number | null | undefined {
  const typed = form.deposit_major.trim()
  if (!typed) return null
  try {
    const minor = majorAmountToMinor(typed, currency)
    return minor > 0 ? minor : undefined
  } catch { return undefined }
}
/** The deposit toward the price as the three settings the server takes together: all null for the whole price. */
function prepayment(): { prepayment_minor: number | null; prepayment_basis: 'per_guest' | 'per_booking' | null; prepayment_refundable: boolean | null } {
  const typed = form.prepayment_major.trim()
  if (!typed) return { prepayment_minor: null, prepayment_basis: null, prepayment_refundable: null }
  let minor: number
  try { minor = majorAmountToMinor(typed, currency) } catch { throw new Error(t('cms.enter_the_deposit_as_an_amount_or_choose_the_full_price')) }
  if (minor <= 0) throw new Error(t('cms.enter_the_deposit_as_an_amount_or_choose_the_full_price'))
  return { prepayment_minor: minor, prepayment_basis: form.prepayment_basis, prepayment_refundable: form.prepayment_refundable }
}
/** The deposit a save sends; an amount that is not one never reaches it as "none". */
function requiredDeposit(): number | null {
  const minor = depositMinor()
  if (minor === undefined) throw new Error(t('cms.enter_the_deposit_as_an_amount_or_leave_it_empty_for_none'))
  return minor
}
function variantPriceMajor(variant: Product['variants'][number]): string {
  const price = variantOffer(variant)
  return price ? minorAmountToMajor(price.unit_amount, price.currency) : ''
}
function variantBilling(variant: Product['variants'][number]): PriceBilling {
  const price = variantOffer(variant)
  return price?.type === 'recurring' ? { type: 'recurring', interval: price.recurring_interval!, interval_count: price.recurring_interval_count! } : { type: 'one_time' }
}

/** The variants and prices as loaded, so a save can tell what changed. */
const loadedCatalogShape = ref('')
const baselineFormSnapshot = ref<string>('')
function isFormDirty(): boolean {
  return baselineFormSnapshot.value !== '' && JSON.stringify(form) !== baselineFormSnapshot.value
}
// The draft is seeded from every read of the row, the first and each writer's re-read.
watch(product, (row) => {
  if (row) {
    if (editVersion.value !== null && isFormDirty()) return
    loadForm(row)
  }
}, { immediate: true })

watch(editorKey, () => {
  if (!stayEditor.value && product.value) loadForm(product.value)
  saveError.value = null
  photoError.value = null
})

// A missing product 404s; a failed read keeps its error state.
watchEffect(() => {
  if (loadFailure.value && isNotFoundError(loadFailure.value)) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.value_1_not_found', { value_1: itemLabel.value }) } }))
})
function loadForm(row: Product) {
  editVersion.value = row.updated_at
  form.kind = row.kind
  // Stay settings belong to a place to stay alone; on any other product they do not apply.
  const stay = row.stay
  form.stay_location_id = stay ? stay.location_id : ''
  form.internal_name = stay ? stay.internal_name : ''
  form.name = row.name
  form.description = row.description
  form.order_url = row.order_url ?? ''
  form.variants = row.variants.map(variant => ({
    id: variant.id,
    name: variant.name,
    sku: variant.sku,
    active: variant.active,
    sort_order: variant.sort_order,
    price_major: variantPriceMajor(variant),
    loaded_price_major: variantPriceMajor(variant),
    billing: variantBilling(variant),
    loaded_billing: variantBilling(variant),
    prices: variant.prices.map(price => ({ ...price })),
  }))
  form.details = { ...row.details }
  form.active = row.active
  form.published = row.publications.find(entry => entry.organization_id === organizationId)?.published ?? false
  form.locations = Object.fromEntries(row.locations.map(entry => [entry.location_id, { active: entry.active, published: entry.published }]))
  form.collection_ids = row.collections.map(entry => entry.collection_id)
  form.image_asset_id = row.image?.asset_id ?? null
  // The configuration row is the capability, so the checkbox is its existence
  // and the fields are its values. The form used to open every product as "Not
  // bookable" with empty defaults, whatever was stored.
  form.bookable = row.booking !== null
  form.booking_duration = row.booking?.duration_minutes === null || row.booking === null ? '' : String(row.booking.duration_minutes)
  form.seating_interval = row.booking?.seating_interval_minutes == null ? '' : String(row.booking.seating_interval_minutes)
  form.confirmation_mode = row.booking?.confirmation_mode ?? 'instant'
  form.advance_notice_minutes = row.booking?.advance_notice_minutes ?? null
  form.scheduling_mode = row.booking?.scheduling_mode ?? 'business'
  form.assigned_member_id = row.booking ? row.booking.assigned_member_id : null
  form.online_payment_required = row.booking?.online_payment_required ?? false
  form.held_online = row.booking?.held_online ?? false
  form.payment_basis = row.booking?.payment_basis ?? 'per_guest'
  form.payment_min_party_size = row.booking?.payment_min_party_size == null ? '' : String(row.booking.payment_min_party_size)
  form.prepayment_major = row.booking?.prepayment_minor == null ? '' : minorAmountToMajor(row.booking.prepayment_minor, currency)
  form.prepayment_basis = row.booking?.prepayment_basis ?? 'per_booking'
  form.prepayment_refundable = row.booking?.prepayment_refundable ?? true
  form.party_size_min = row.booking?.party_size_min == null ? '' : String(row.booking.party_size_min)
  form.party_size_max = row.booking?.party_size_max == null ? '' : String(row.booking.party_size_max)
  form.minimum_guest_age = row.booking?.minimum_guest_age == null ? '' : String(row.booking.minimum_guest_age)
  form.accessibility_contact_required = row.booking?.accessibility_contact_required ?? false
  const deposit = stay ? stay.deposit_minor : row.booking?.deposit_minor ?? null
  form.deposit_major = deposit === null ? '' : minorAmountToMajor(deposit, currency)
  form.booking_capacity = row.booking?.default_capacity === null || row.booking === null ? '' : String(row.booking.default_capacity)
  form.check_in_time = stay?.check_in_time ?? ''
  form.check_in_end_time = stay?.check_in_end_time ?? ''
  form.check_out_time = stay?.check_out_time ?? ''
  form.max_guests = stay ? String(stay.max_guests) : ''
  form.min_nights = stay ? String(stay.min_nights) : ''
  const weekend = stay?.calendar_rules?.weekend_price_minor
  form.weekend_price_major = weekend === undefined ? '' : minorAmountToMajor(weekend, currency)
  form.direct_discounts = editorDiscounts(stay?.calendar_rules?.pricing_rules)
  form.stay_member_id = stay ? stay.assigned_member_id : null
  form.stay_property_type_group = stay ? stay.property_type_group : null
  form.stay_property_type = stay ? stay.property_type : null
  form.stay_listing_type = stay ? stay.listing_type : null
  form.stay_total_floors = stay && stay.total_floors !== null ? String(stay.total_floors) : ''
  form.stay_listing_floor = stay && stay.listing_floor !== null ? String(stay.listing_floor) : ''
  form.stay_year_built = stay && stay.year_built !== null ? String(stay.year_built) : ''
  form.stay_property_size = stay && stay.property_size !== null ? String(stay.property_size) : ''
  form.stay_property_size_unit = stay ? stay.property_size_unit : null
  form.stay_bedrooms = stay && stay.bedrooms !== null ? String(stay.bedrooms) : ''
  form.stay_beds = stay && stay.beds !== null ? String(stay.beds) : ''
  form.stay_bathrooms = stay && stay.bathrooms !== null ? String(stay.bathrooms) : ''
  form.stay_amenities = stay ? [...stay.amenities] : []
  form.stay_amenity_answers = stay ? stay.amenity_answers.map(answer => ({ ...answer })) : []
  form.stay_cancellation_policy = stay ? stay.cancellation_policy : NEW_HOME_CANCELLATION_POLICIES.cancellation_policy
  form.stay_long_term_cancellation_policy = stay ? stay.long_term_cancellation_policy : NEW_HOME_CANCELLATION_POLICIES.long_term_cancellation_policy
  loadedCatalogShape.value = catalogShapeOf()
  baselineFormSnapshot.value = JSON.stringify(form)
}

function setDetail(definition: ProductDetailField, value: ProductDetailValue) {
  const key = productDetailKey(definition)
  if ((typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)) Reflect.deleteProperty(form.details, key)
  else form.details[key] = value
}
function textValue(definition: ProductDetailField): string {
  const value = form.details[productDetailKey(definition)]
  return typeof value === 'string' ? value : ''
}
const propertyTypeErrors = computed(() => {
  const errors: Record<string, string> = {}
  if ((form.stay_property_type_group || form.stay_property_type) && !(form.stay_property_type_group && form.stay_property_type && isStayPropertyType(form.stay_property_type_group, form.stay_property_type))) errors.property_type = 'Choose a property type in this group, or clear both.'
  for (const [field, value] of [['total_floors', form.stay_total_floors], ['listing_floor', form.stay_listing_floor], ['year_built', form.stay_year_built]] as const) {
    if (value.trim() && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) errors[field] = 'Enter a positive whole number.'
  }
  if (form.stay_total_floors.trim() && form.stay_listing_floor.trim() && Number(form.stay_listing_floor) > Number(form.stay_total_floors)) errors.listing_floor = 'The listing floor cannot exceed the number of floors in the building.'
  const size = form.stay_property_size.trim()
  if (size && (!Number.isFinite(Number(size)) || Number(size) <= 0)) errors.property_size = 'Enter a positive property size.'
  if (size && !form.stay_property_size_unit) errors.property_size_unit = 'Choose a unit for the property size.'
  if (!size && form.stay_property_size_unit) errors.property_size = 'Enter the property size, or clear its unit.'
  return errors
})

const stayPricingRules = () => {
  const previous = product.value?.stay?.calendar_rules
  const weekend = form.weekend_price_major.trim()
  return parseStayCalendarRules({
    ...previous,
    weekend_price_minor: weekend ? majorAmountToMinor(weekend, currency) : undefined,
    pricing_rules: editorPricingRules(form.direct_discounts, previous?.pricing_rules),
  })
}
const stayPricingRulesChanged = () => JSON.stringify(stayPricingRules()) !== JSON.stringify(product.value?.stay?.calendar_rules ?? null)

const sectionValid = computed(() => {
  if (stayEditor.value && editorKey.value === 'price') {
    try {
      stayPricingRules()
      const base = form.variants[0]?.price_major.trim()
      if (base) majorAmountToMinor(base, currency)
      return true
    } catch {
      return false
    }
  }
  if (editorKey.value === 'kind') return PRODUCT_KINDS.includes(form.kind as ProductKind)
  if (editorKey.value === 'internal-name') return Boolean(form.internal_name.trim())
  if (editorKey.value === 'name') return Boolean(form.name.trim())
  if (editorKey.value === 'description') return form.description.length <= PRODUCT_LIMITS.description
  if (editorKey.value === 'guests') return Number.isInteger(Number(form.max_guests)) && Number(form.max_guests) >= 1 && Number(form.max_guests) <= 99
  if (editorKey.value === 'security-deposit') return depositMinor() !== undefined
  if (editorKey.value === 'availability') return Number.isInteger(Number(form.min_nights)) && Number(form.min_nights) >= 1 && Number(form.min_nights) <= MAX_STAY_NIGHTS
  if (editorKey.value === 'arrival-time') return checkInWindowValid()
  if (editorKey.value === 'property-type') {
    return !Object.keys(propertyTypeErrors.value).length
  }
  if (editorKey.value === 'rooms') {
    const bedroomsStr = String(form.stay_bedrooms ?? '').trim()
    const bedsStr = String(form.stay_beds ?? '').trim()
    const bathroomsStr = String(form.stay_bathrooms ?? '').trim()
    const b = bedroomsStr ? Number(bedroomsStr) : null
    const beds = bedsStr ? Number(bedsStr) : null
    const ba = bathroomsStr ? Number(bathroomsStr) : null
    const invalidBedrooms = b !== null && (!Number.isInteger(b) || b < 0 || b > 50)
    const invalidBeds = beds !== null && (!Number.isSafeInteger(beds) || beds < 0)
    const invalidBaths = ba !== null && (ba < 0 || ba > 50 || (ba * 2) % 1 !== 0)
    return !invalidBedrooms && !invalidBeds && !invalidBaths
  }
  // Every home has the member who looks after it.
  if (editorKey.value === 'team') return Boolean(form.stay_member_id)
  return true
})

/** A place to stay is created at a location, with arrival and departure times, how many it sleeps and who looks after it. */
function stayIncomplete(): boolean {
  const guests = Number(form.max_guests)
  const nights = Number(form.min_nights)
  return !form.internal_name.trim() || !form.stay_location_id || !form.stay_member_id || !checkInWindowValid()
    || !Number.isInteger(guests) || guests < 1 || guests > 99 || !Number.isInteger(nights) || nights < 1 || nights > MAX_STAY_NIGHTS
}
/** Start and checkout are times; the end is a time other than the start, or empty for a flexible end. */
function checkInWindowValid(): boolean {
  return (form.check_in_time === '' || MINUTE_TIME_PATTERN.test(form.check_in_time)) && (form.check_out_time === '' || MINUTE_TIME_PATTERN.test(form.check_out_time))
    && (form.check_in_end_time === '' || (MINUTE_TIME_PATTERN.test(form.check_in_end_time) && form.check_in_end_time !== form.check_in_time))
}
const stayHostProfilePublished = computed(() => loaded.value?.hostProfilePublished === true)
function stayAssigneeSummary(): string {
  if (!form.stay_member_id) return t('cms.unassigned')
  if (form.stay_member_id === product.value?.stay?.assigned_member_id) return loaded.value?.assignedMemberName ?? t('cms.assigned_member_not_found_in_this_business')
  if (schedulingMembersError.value) return t('cms.team_members_could_not_be_loaded')
  if (!schedulingMembers.value) return t('cms.loading_team_members')
  return schedulingMembers.value.members.find(candidate => candidate.id === form.stay_member_id)?.name ?? t('cms.assigned_member_not_found_in_this_business')
}
function roomsSummary(): string {
  const parts: string[] = []
  const bedroomsStr = String(form.stay_bedrooms ?? '').trim()
  const bedsStr = String(form.stay_beds ?? '').trim()
  const bathroomsStr = String(form.stay_bathrooms ?? '').trim()
  if (bedroomsStr) parts.push(bedroomsStr === '0' ? 'Studio' : `${bedroomsStr} ${Number(bedroomsStr) === 1 ? 'bedroom' : 'bedrooms'}`)
  if (bedsStr) parts.push(`${bedsStr} ${Number(bedsStr) === 1 ? 'bed' : 'beds'}`)
  if (bathroomsStr) parts.push(`${bathroomsStr} ${Number(bathroomsStr) === 1 ? 'bath' : 'baths'}`)
  return parts.length ? parts.join(' · ') : t('cms.none_set')
}
// A walk opened from a location's catalog creates the place to stay there.
if (isNew.value && !form.stay_location_id && locationId.value) form.stay_location_id = locationId.value

// ── The index ─────────────────────────────────────────────
// The saved assignee comes from the product read; assignment controls load their choices.
const { data: schedulingMembers, error: schedulingMembersError } = useMemberSchedulingList(() =>
  isNew.value && form.kind === 'stay' || ['booking', 'team'].includes(detailKey.value ?? '') ? organizationId : null)
/** The assignee by its loaded name; a read failure, a pending read or an unknown id says so. */
function assignmentSummary(): string {
  const assignment = isNew.value ? form : product.value?.booking
  if (!assignment?.assigned_member_id) return t('cms.unassigned')
  if (schedulingMembersError.value) return t('cms.team_members_could_not_be_loaded')
  if (!schedulingMembers.value) return t('cms.loading_team_members')
  const member = schedulingMembers.value.members.find(member => member.id === assignment.assigned_member_id)
  return member ? `${member.name}${(experienceEditor.value || legalEditor.value) && member.scheduling?.public_approved !== 1 ? t('cms.profile_not_published') : ''}` : t('cms.assigned_member_not_found_in_this_business')
}

function priceSummary(): string {
  const row = product.value
  if (!row) return ''
  const amount = priceLabel(row, true)
  if (amount) return amount
  // Priced in words — "Contact us for group pricing" — is a price the merchant
  // set, and the public page shows it; "No price set" would call it missing.
  const note = row.details[PRICING_NOTE_HANDLE]
  return typeof note === 'string' && note.trim() ? note : t('cms.no_price_set')
}

function collectionsSummary(): string {
  const names = collections.value.filter(row => form.collection_ids.includes(row.id)).map(row => row.name)
  return names.length ? names.join(', ') : t('cms.not_in_a_collection_9e240f')
}

function detailSummary(key: string): string {
  const value = product.value?.details[key as ProductDetailKey]
  return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : value === true ? t('cms.on') : value === false ? t('cms.off_ca7981') : t('cms.not_provided')
}

function hasDetail(field: ProductDetailField): boolean {
  const value = product.value?.details[field.key]
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' ? Boolean(value.trim()) : field.key === 'featured' ? value === true : typeof value === 'boolean'
}

const additionalDetails = computed(() => {
  const row = product.value
  if (!row || arrivalTab.value) return []
  if (row.kind !== 'stay') return (offeringScreen.value?.rows ?? []).filter(item => item.optional_detail && item.to)
    .map(item => ({ id: item.id, label: item.label, to: item.to! }))
  const visible = new Set(navigationGroups.value.flatMap(group => group.items.map(item => item.id)))
  return [
    ...definitions.value.filter(field => ![PRICING_NOTE_HANDLE, 'tagline'].includes(field.key) && !isStayFocusedDetail(field.key) && !visible.has(field.key)).map(field => ({ id: field.key, label: field.name, icon: field.icon, to: sectionPath(`attributes/${field.id}`) })),

  ]
})

const offeringScreen = computed(() => loaded.value?.offering ?? null)

const navigationGroups = computed<EditorNavigationGroup[]>(() => {
  const saved = product.value
  if (isNew.value) return []
  // A product that failed to load has nothing to summarize; the level shows the failure.
  if (!saved || loadError.value) return []
  if (saved.kind !== 'stay') {
    const screen = offeringScreen.value
    return screen ? [{ id: saved.kind, items: screen.rows.filter(item => !item.optional_detail) }] : []
  }
  if (arrivalTab.value) {
    const home = arrivalHome.value
    if (!home || arrivalError.value) return []
    return [{ id: 'arrival', items: [
      { id: 'arrival-time', label: '', get summary() { return `${stayCheckInWindow(saved.stay!.check_in_time, saved.stay!.check_in_end_time)} · ${saved.stay!.check_out_time ?? t('cms.checkout_time_not_set')}` }, to: sectionPath('arrival-time') },
      { id: 'directions', get label() { return t('cms.directions') }, get summary() { return home.directions || t('cms.add_details') }, placeholder: !home.directions, to: sectionPath('directions') },
      { id: 'check-in-method', get label() { return t('cms.check_in_method') }, get summary() { return home.check_in_method ? stayCheckInMethods(locale.value)[home.check_in_method].label : t('cms.add_details') }, placeholder: !home.check_in_method, to: sectionPath('check-in-method') },
      { id: 'wifi', get label() { return t('cms.wifi_details') }, get summary() { return home.wifi_network || t('cms.add_details') }, placeholder: !home.wifi_network, to: sectionPath('wifi') },
      { id: 'house-manual', get label() { return t('cms.house_manual') }, get summary() { return home.house_manual || t('cms.add_details') }, placeholder: !home.house_manual, to: sectionPath('house-manual') },
      { id: 'house-rules', get label() { return t('cms.house_rules') }, get summary() { return savedHouseRules.value.join('\n') || t('cms.add_details') }, placeholder: !savedHouseRules.value.length, to: sectionPath('house-rules') },
      { id: 'checkout-instructions', get label() { return t('cms.checkout_instructions') }, get summary() { return home.checkout_instructions.length ? `${home.checkout_instructions.length} ${home.checkout_instructions.length === 1 ? t('cms.instruction') : t('cms.instructions_238fa2')}` : t('cms.add_details') }, placeholder: !home.checkout_instructions.length, to: sectionPath('checkout-instructions') },
      // What a clean must leave, for the cleaning team: Done asks for it.
      { id: 'turnover-checklist', get label() { return t('cms.turnover_checklist') }, get summary() { return home.turnover_checklist_items ? `${home.turnover_checklist_items} ${home.turnover_checklist_items === 1 ? t('cms.item_4a33ea') : t('cms.items_5f3c4f')}` : t('cms.add_details') }, placeholder: !home.turnover_checklist_items, to: sectionPath('turnover-checklist') },
    ] }]
  }
  const otherDetails = definitions.value.filter(field => ![PRICING_NOTE_HANDLE, 'tagline'].includes(field.key) && !isStayFocusedDetail(field.key) && hasDetail(field)).map(field => ({
    id: field.key, label: field.name, summary: detailSummary(field.key), placeholder: saved!.details[field.key] === undefined, to: sectionPath(`attributes/${field.id}`),
  }))
  return [{
    id: 'item',
    items: [
      { id: 'photo', get label() { return t('cms.photos_5e3147') }, get summary() { return photoAssets.value.length ? `${photoAssets.value.length} ${photoAssets.value.length === 1 ? t('cms.photo_55c64d') : t('cms.photos')}` : t('cms.no_photos_yet') }, placeholder: !photoAssets.value.length, to: sectionPath('photo') },
      { id: 'internal-name', get label() { return t('cms.internal_name') }, summary: form.internal_name, to: sectionPath('internal-name') },
      { id: 'name', get label() { return t('cms.listing_title') }, get summary() { return form.name || t('cms.not_named_yet') }, placeholder: !form.name, to: sectionPath('name') },
      { id: 'description', get label() { return t('cms.description') }, get summary() { return form.description || t('cms.nothing_written_yet') }, placeholder: !form.description, to: sectionPath('description') },
      ...(saved.page
        ? [{ id: 'page', get label() { return t('cms.page_content') }, summary: saved.page.title, ...(canPreview.value ? { to: `/dashboard/${String(route.params.org_slug)}/website/pages/${encodeURIComponent(saved.page.id)}` } : {}) }]
        : []),
      { id: 'price', get label() { return t('cms.nightly_price') }, summary: priceSummary(), placeholder: !priceLabel(saved, true) && !(typeof saved.details[PRICING_NOTE_HANDLE] === 'string' && saved.details[PRICING_NOTE_HANDLE].trim()), to: sectionPath('price') },
      {
        id: 'property-type',
        get label() { return t('cms.property_type') },
        get summary() { return saved.stay?.listing_type
          ? `${stayListingTypes(locale.value)[saved.stay.listing_type].label}${saved.stay.property_type_group ? ` · ${stayPropertyTypeGroups(locale.value)[saved.stay.property_type_group].label}` : ''}`
          : saved.stay?.property_type
            ? `${stayPropertyTypes(locale.value)[saved.stay.property_type].label}${saved.stay.property_type_group ? ` · ${stayPropertyTypeGroups(locale.value)[saved.stay.property_type_group].label}` : ''}`
            : t('cms.choose_property_type') },
        placeholder: !saved.stay?.listing_type && !saved.stay?.property_type,
        to: sectionPath('property-type'),
      },
      {
        id: 'rooms',
        get label() { return t('cms.rooms_and_beds') },
        summary: roomsSummary(),
        placeholder: !form.stay_bedrooms && !form.stay_beds && !form.stay_bathrooms,
        to: sectionPath('rooms'),
      },
      {
        id: 'amenities',
        get label() { return t('cms.amenities') },
        get summary() { return saved.stay!.amenities.length
          ? `${saved.stay!.amenities.length} ${saved.stay!.amenities.length === 1 ? t('cms.amenity') : t('cms.amenities_514362')}`
          : t('cms.no_amenities_selected') },
        placeholder: !saved.stay!.amenities.length,
        to: sectionPath('amenities'),
      },
      {
        id: 'accessibility', get label() { return t('cms.accessibility_features') },
        get summary() { return saved.stay!.accessibility.filter(answer => answer.available !== null).map(answer => `${stayHomeAccessibilityDefinitions(locale.value)[answer.feature].label}${answer.available === false ? ': Not available' : ''}`).join(', ') || t('cms.add_details') },
        placeholder: !saved.stay!.accessibility.some(answer => answer.available !== null),
        to: sectionPath('accessibility'),
      },
      {
        id: 'cancellation',
        get label() { return t('cms.cancellation_policy') },
        get summary() { return saved.stay!.cancellation_policy
          ? stayCancellationPolicies(locale.value)[saved.stay!.cancellation_policy].label
          : t('cms.no_policy_set') },
        placeholder: !saved.stay!.cancellation_policy,
        to: sectionPath('cancellation'),
      },
      { id: 'agreement', label: agreementLabel('stay', false, locale.value), get summary() { return saved.agreement_template ? t('cms.your_template') : saved.agreement?.file_name ?? t('cms_semantics.no_agreement') }, placeholder: !saved.agreement && !saved.agreement_template, to: sectionPath('agreement') },
      { id: 'availability', get label() { return t('cms.availability') }, get summary() { return t('cms.value_1_value_2_minimum', { value_1: saved.stay!.min_nights, value_2: saved.stay!.min_nights === 1 ? t('cms.night') : t('cms.nights') }) }, to: sectionPath('availability') },
      { id: 'guests', get label() { return t('cms.number_of_guests') }, get summary() { return `${saved.stay!.max_guests} ${saved.stay!.max_guests === 1 ? t('cms.guest_84983c') : t('cms.guests_21d1f8')}` }, to: sectionPath('guests') },
      { id: 'security-deposit', get label() { return t('cms.security_deposit') }, get summary() { return saved.stay!.deposit_minor === null ? t('cms_semantics.no_deposit') : `${minorAmountToMajor(saved.stay!.deposit_minor, currency)} ${currency}` }, placeholder: saved.stay!.deposit_minor === null, to: sectionPath('security-deposit') },
      { id: 'house-rules', get label() { return t('cms.house_rules') }, get summary() { return savedHouseRules.value.join('\n') || t('cms.add_details') }, placeholder: !savedHouseRules.value.length, to: sectionPath('house-rules') },
      { id: 'guest-safety', get label() { return t('cms.guest_safety') }, get summary() { return savedSafety.value.join('\n') || t('cms.add_details') }, placeholder: !savedSafety.value.length, to: sectionPath('guest-safety') },
      { id: 'location', get label() { return t('cms.location') }, get summary() { return stayLocationError.value || (stayLocation.value ? formatPostalAddress(stayLocation.value.address) || t('cms.add_address') : t('cms.loading_location_f251d6')) }, placeholder: !stayLocation.value?.address, to: sectionPath('location') },
      { id: 'team', get label() { return t('cms.looked_after_by') }, summary: stayAssigneeSummary(), to: sectionPath('team') },
      { id: 'questions', get label() { return t('cms.questions') }, icon: 'i-lucide-message-square-text', summary: formQuestionsSummary(saved.stay!.questions, locale.value), placeholder: !saved.stay!.questions.length, to: sectionPath('questions') },
      ...otherDetails,
      ...(form.collection_ids.length ? [{ id: 'collections', label: sectionLabels.collections, summary: collectionsSummary(), to: sectionPath('collections') }] : []),
      {
        id: 'publication',
        get label() { return draftStay.value ? t('cms.complete_steps_to_publish') : published.value ? t('cms.listed') : t('cms.unlisted') },
        lead: draftStay.value ? { icon: 'i-lucide-list-checks' } : undefined,
        get summary() { return draftStay.value ? (stayHasNightlyPrice.value ? stayHostProfilePublished.value ? t('cms.review_and_publish_your_listing') : t('cms.publish_your_host_profile') : t('cms.add_a_nightly_price')) : published.value ? (saved.active ? t('cms.your_listing_is_visible_on_your_website') : t('cms.your_listing_is_visible_bookings_are_paused')) : t('cms.your_listing_is_hidden_from_your_website_publish_it_when_you_re') },
        status: draftStay.value ? undefined : published.value ? 'success' as const : 'neutral' as const,
        to: sectionPath('publication'),
      },
    ].sort((left, right) => rowRank(left.id) - rowRank(right.id)),
  }]
})

const activeNavigationItem = computed(() => {
  const directDetail = typeof route.params.definition_id === 'string' ? route.params.definition_id : null
  if (detailKey.value === 'attributes' && directDetail && navigationGroups.value.some(group => group.items.some(item => item.id === directDetail))) return directDetail
  return (experienceEditor.value || legalEditor.value) && detailKey.value === 'booking' && route.params.concern === 'assignment' ? 'assignment' : detailKey.value
})

/**
 * The row the editor opens on a wide screen: the first one that opens a leaf
 * beside this index. A row that leads into a level of its own — Bookings,
 * Pricing — would open that level too and push this index off the screen.
 */
const LEAF_SECTIONS: readonly string[] = ['photo', 'internal-name', 'name', 'description', 'price', 'kind', 'order-url', 'options', 'shipping', 'property-type', 'rooms', 'guests', 'security-deposit', 'availability', 'arrival-time', 'directions', 'wifi', 'house-manual', 'house-rules', 'team']
const autoOpenTarget = computed(() => draftStay.value && !arrivalTab.value ? null : navigationGroups.value[0]?.items.find(item => LEAF_SECTIONS.includes(item.id) && !(stayEditor.value && item.id === 'description') && item.to === sectionPath(item.id))?.to ?? null)

const STAY_ROW_ORDER = ['publication', 'photo', 'internal-name', 'name', 'property-type', 'rooms', 'price', 'availability', 'guests', 'description', 'amenities', 'accessibility', 'location', 'house-rules', 'guest-safety', 'cancellation', 'security-deposit', 'agreement', 'team', 'questions', 'featured', 'collections']
function rowRank(id: string) {
  const at = STAY_ROW_ORDER.indexOf(id)
  return at === -1 ? STAY_ROW_ORDER.length : at
}

/**
 * The sections this product actually has, read from the rows it offers rather
 * than from a list of every section a product could ever have — a product being
 * created composes its essential facts together rather than opening rows.
 */
const openSections = computed(() => [...navigationGroups.value.flatMap(group => group.items.filter(item => (item.id !== 'page' || canPreview.value) && (item.id !== 'kind' || managesCatalog.value)).map(item => item.id)), ...additionalDetails.value.map(item => item.id), ...(Object.hasOwn(fieldDocuments.value, `attributes/${String(route.params.definition_id)}`) ? ['attributes'] : [])])

// A section this product does not have 404s. A watcher, not a setup-time check:
// moving between leaves reuses this component.
watchEffect(() => {
  if (isNew.value) {
    if (detailKey.value || !managesCatalog.value) showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
    return
  }
  // A product that failed to load has no rows, and every real section would
  // read as unsupported; the failure is shown instead, never a 404.
  if (!product.value || loadError.value) return
  // Private rows exist only after their home is read. A pending or failed
  // read shows its own state rather than rejecting the concern being opened.
  if (arrivalTab.value && (!arrivalHome.value || arrivalError.value)) return
  if (detailKey.value && (product.value.kind === 'stay' || offeringScreen.value) && !openSections.value.includes(detailKey.value)) {
    showError(createError({ statusCode: 404, get statusMessage() { return t('cms.page_not_found') } }))
  }
})

// ── Save / cancel ───────────────────────────────────────
function carryPrice(price: Price) {
  return {
    id: price.id, unit_amount: price.unit_amount, currency: price.currency, location_id: price.location_id,
    active: price.active, type: price.type, recurring_interval: price.recurring_interval,
    recurring_interval_count: price.recurring_interval_count, tax_behavior: price.tax_behavior,
    compare_at_unit_amount: price.compare_at_unit_amount, valid_from_at: price.valid_from_at,
    valid_until_at: price.valid_until_at, source: price.source,
  }
}

/** The variants and prices this form is describing, exactly as they would be sent. */
function buildCatalog() {
  // This box shows one amount: what this location pays, in this site's
  // currency. Every other offer the variant carries — another location's
  // price, another currency, a recurring term — is restated untouched, with
  // its own id, so editing the one amount on screen cannot silently retire the
  // ones that are not.
  const selection = { currency, location_id: priceLocationId(), at: new Date().toISOString() }
  const priceFor = (variant: VariantDraft) => {
    const typed = variant.price_major.trim()
    if (typed === variant.loaded_price_major.trim()) return variant.prices.map(carryPrice)
    const governing = selectPrice(variant.prices.filter(price => price.location_id === selection.location_id), selection)
    // An empty box is not a price of zero. Zero is typed, and means free.
    if (!typed) return variant.prices.filter(price => price.id !== governing?.id).map(carryPrice)
    if (!governing) {
      const displayed = selectPrice(variant.prices, selection)
      return [...variant.prices.map(carryPrice), { ...(displayed ? carryPrice(displayed) : {}), id: undefined, unit_amount: majorAmountToMinor(typed, currency), currency, location_id: priceLocationId() }]
    }
    return variant.prices.map(price => (price.id === governing.id
      ? { ...carryPrice(price), unit_amount: majorAmountToMinor(typed, price.currency) }
      : carryPrice(price)))
  }
  const variants = form.variants.map(variant => ({
    id: variant.id,
    name: variant.name,
    // The form supplies the full intended variant state.
    sku: variant.sku,
    active: variant.active,
    sort_order: variant.sort_order,
    prices: priceFor(variant),
  }))
  return { variants }
}

function catalogShapeOf() {
  return JSON.stringify(buildCatalog())
}

function isSafetyConcern(concern: unknown): concern is StaySafetySection {
  return typeof concern === 'string' && Object.hasOwn(staySafetySections(locale.value), concern)
}

function payload(concern?: ProductConcern) {
  if (!isNew.value) {
    if (!editVersion.value) throw new Error(t('cms.read_the_saved_product_before_editing_it'))
    const version = { updated_at: editVersion.value }
    if (editorKey.value === 'internal-name') return { ...version, stay: { internal_name: form.internal_name.trim() } }
    if (editorKey.value === 'description') {
      const field = stayEditor.value ? STAY_DESCRIPTION_DETAIL_KEYS.find(key => key === route.params.section) : undefined
      return field ? { ...version, details_mode: 'merge', details: { [field]: form.details[field] ?? null } }
        : { ...version, description: form.description, details_mode: 'merge', details: { tagline: form.details.tagline ?? null } }
    }
  }
  if (!isNew.value && !stayEditor.value) {
    const version = { updated_at: editVersion.value }
    if (editorKey.value === 'price' && typeof route.params.product_variant_id === 'string') {
      const variant = form.variants.find(entry => entry.id === route.params.product_variant_id)
      if (!variant) throw new Error(t('cms.choose_a_saved_variant_before_editing_its_price'))
      const selection = { currency, location_id: priceLocationId(), at: new Date().toISOString() }
      const typed = variant.price_major.trim(), loaded = variant.loaded_price_major.trim()
      // Changing how it is charged retires the offer it was and adds the one it becomes, in the same save.
      const prices = JSON.stringify(variant.billing) === JSON.stringify(variant.loaded_billing)
        ? scopedPriceAmountPatch(variant.prices, { ...selection, billing: variant.billing }, typed, loaded)
        : [...scopedPriceAmountPatch(variant.prices, { ...selection, billing: variant.loaded_billing }, '', loaded),
          // The offer it becomes keeps the tax treatment of the one it replaces.
          ...scopedPriceAmountPatch(variant.prices, { ...selection, billing: variant.billing }, typed, '')
            .map(patch => 'id' in patch ? patch : { ...patch, tax_behavior: variantOffer(variant)?.tax_behavior ?? 'unspecified' })]
      return { ...version, ...(prices.length ? { variants: [{ id: variant.id, prices }] } : {}),
        ...(form.variants.length === 1 ? { details_mode: 'merge', details: { [PRICING_NOTE_HANDLE]: form.details[PRICING_NOTE_HANDLE] || null } } : {}),
      }
    }
    throw new Error(t('cms.this_product_setting_has_its_own_save_action'))
  }
  if (form.kind === 'stay' && !isNew.value && editorKey.value === 'amenities') return { stay: { amenities: form.stay_amenities } }
  if (form.kind === 'stay' && !isNew.value && editorKey.value === 'location' && STAY_LOCATION_DETAIL_KEYS.some(key => key === route.params.field)) {
    const key = STAY_LOCATION_DETAIL_KEYS.find(key => key === route.params.field)!
    return { details_mode: 'merge', details: { [key]: form.details[key] ?? null } }
  }
  if (isSafetyConcern(concern)) {
    if (product.value?.kind !== 'stay') throw new Error(t('cms.guest_safety_requires_a_place_to_stay'))
    return {
      details_mode: 'merge',
      details: Object.fromEntries(staySafetySectionKeys(concern).map(key => [key, form.details[key] ?? null])),
      ...(concern === 'devices' ? { stay: { amenity_answers: STAY_ALARM_AMENITIES.flatMap(code => {
        const available = stayAmenityAvailability(form.stay_amenity_answers, code)
        return available === stayAmenityAvailability(product.value!.stay!.amenity_answers, code) ? [] : [{ code, available }]
      }) } } : {}),
    }
  }
  if (concern === 'arrival-time') {
    if (!product.value?.stay) throw new Error(t('cms.arrival_times_require_a_place_to_stay'))
    return { stay: { check_in_time: form.check_in_time || null, check_in_end_time: form.check_in_end_time || null, check_out_time: form.check_out_time || null } }
  }
  if (concern === 'house-rules' || concern === 'additional-rules') {
    const stay = product.value?.stay
    if (!stay) throw new Error(t('cms.house_rules_require_a_place_to_stay'))
    const keys = concern === 'additional-rules' ? ['house_rules'] : mainHouseRuleKeys
    return {
      details_mode: 'merge',
      details: Object.fromEntries(keys.map(key => [key, form.details[key] ?? null])),
      ...(concern === 'house-rules' && Number(form.max_guests) !== stay.max_guests ? { stay: { max_guests: Number(form.max_guests) } } : {}),
    }
  }
  if (form.kind === 'stay' && !isNew.value && editorKey.value === 'property-type') return { stay: {
    property_type_group: form.stay_property_type_group,
    property_type: form.stay_property_type,
    listing_type: form.stay_listing_type,
    total_floors: form.stay_total_floors.trim() ? Number(form.stay_total_floors) : null,
    listing_floor: form.stay_listing_floor.trim() ? Number(form.stay_listing_floor) : null,
    year_built: form.stay_year_built.trim() ? Number(form.stay_year_built) : null,
    property_size: form.stay_property_size.trim() ? Number(form.stay_property_size) : null,
    property_size_unit: form.stay_property_size_unit,
  } }
  // Variants and prices are restated only when they changed. A save
  // that renames a product says nothing about what it costs, and a patch that
  // omits variants leaves every offer exactly as it is.
  const catalog = buildCatalog()
  // A product being created with only a name says nothing about variants, and
  // the canonical writer gives it its one default variant. An empty list is a
  // claim that it has none, which is not a product.
  const describesCatalog = catalog.variants.length > 0
  const changed = JSON.stringify(catalog) !== loadedCatalogShape.value
  return {
    kind: assertProductKind(form.kind),
    name: form.name.trim(),
    description: form.description,
    order_url: form.order_url || null,
    ...(changed && describesCatalog ? {
      ...catalog,
      ...(!isNew.value ? {
        variants_mode: 'replace',
        variants: catalog.variants.map(variant => ({ ...variant, prices_mode: 'replace' })),
      } : {}),
    } : {}),
    ...(isNew.value ? { details: form.details } : {}),
    active: form.active,
    // Stay settings are restated only when they are what is being saved, so a
    // description save never writes back settings someone else changed, and
    // each leaf updates only the stay fields it owns.
    ...(form.kind === 'stay' && isNew.value ? { stay: {
      internal_name: form.internal_name.trim(),
      location_id: form.stay_location_id,
      check_in_time: form.check_in_time || null,
      check_in_end_time: form.check_in_end_time || null,
      check_out_time: form.check_out_time || null,
      max_guests: Number(form.max_guests),
      min_nights: Number(form.min_nights),
      assigned_member_id: form.stay_member_id,
      property_type_group: form.stay_property_type_group || null,
      property_type: form.stay_property_type || null,
      listing_type: form.stay_listing_type,
      total_floors: form.stay_total_floors.trim() ? Number(form.stay_total_floors) : null,
      listing_floor: form.stay_listing_floor.trim() ? Number(form.stay_listing_floor) : null,
      year_built: form.stay_year_built.trim() ? Number(form.stay_year_built) : null,
      property_size: form.stay_property_size.trim() ? Number(form.stay_property_size) : null,
      property_size_unit: form.stay_property_size_unit,
      bedrooms: String(form.stay_bedrooms ?? '').trim() && !Number.isNaN(Number(form.stay_bedrooms)) ? Number(form.stay_bedrooms) : null,
      beds: String(form.stay_beds ?? '').trim() && !Number.isNaN(Number(form.stay_beds)) ? Number(form.stay_beds) : null,
      bathrooms: String(form.stay_bathrooms ?? '').trim() && !Number.isNaN(Number(form.stay_bathrooms)) ? Number(form.stay_bathrooms) : null,
      amenities: form.stay_amenities,
      cancellation_policy: form.stay_cancellation_policy || null,
      long_term_cancellation_policy: form.stay_long_term_cancellation_policy || null,
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'guests' ? { stay: {
      max_guests: Number(form.max_guests),
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'security-deposit' ? { stay: {
      deposit_minor: depositMinor(),
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'price' && stayPricingRulesChanged() ? { stay: {
      calendar_rules: stayPricingRules(),
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'availability' ? { stay: {
      min_nights: Number(form.min_nights),
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'team' ? { stay: {
      assigned_member_id: form.stay_member_id,
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'rooms' ? { stay: {
      bedrooms: String(form.stay_bedrooms ?? '').trim() && !Number.isNaN(Number(form.stay_bedrooms)) ? Number(form.stay_bedrooms) : null,
      beds: String(form.stay_beds ?? '').trim() && !Number.isNaN(Number(form.stay_beds)) ? Number(form.stay_beds) : null,
      bathrooms: String(form.stay_bathrooms ?? '').trim() && !Number.isNaN(Number(form.stay_bathrooms)) ? Number(form.stay_bathrooms) : null,
    } } : {}),
    ...(form.kind === 'stay' && !isNew.value && editorKey.value === 'cancellation' ? { stay: {
      cancellation_policy: form.stay_cancellation_policy || null,
      long_term_cancellation_policy: form.stay_long_term_cancellation_policy || null,
    } } : {}),
  }
}

const sectionUnchanged = computed(() => {
  const row = product.value
  if (!row) return false
  if (editorKey.value === 'internal-name') return form.internal_name.trim() === row.stay?.internal_name
  if (editorKey.value === 'security-deposit') return depositMinor() === (row.stay?.deposit_minor ?? null)
  if (editorKey.value === 'description') {
    const field = stayEditor.value ? STAY_DESCRIPTION_DETAIL_KEYS.find(key => key === route.params.section) : undefined
    return field ? (form.details[field] ?? null) === (row.details[field] ?? null)
      : form.description === row.description && (form.details.tagline ?? null) === (row.details.tagline ?? null)
  }
  if (editorKey.value === 'price') {
    const variant = typeof route.params.product_variant_id === 'string' ? form.variants.find(entry => entry.id === route.params.product_variant_id) : stayEditor.value ? form.variants[0] : null
    return Boolean((!stayEditor.value || !sectionValid.value || !stayPricingRulesChanged()) && variant && variant.price_major.trim() === variant.loaded_price_major.trim() && JSON.stringify(variant.billing) === JSON.stringify(variant.loaded_billing) && (form.details[PRICING_NOTE_HANDLE] ?? null) === (row.details[PRICING_NOTE_HANDLE] ?? null))
  }
  return false
})

const creationNoun = computed(() => form.kind === 'service' ? 'practice area' : itemLabel.value.toLowerCase())
const newTitle = computed(() => newRecordLabels(creationNoun.value).title)
const stayDefaultIntent = computed(() => {
  if (!stayEditor.value) return null
  if (editorKey.value === 'availability') return JSON.stringify([productId.value, 'availability', form.min_nights])
  if (editorKey.value !== 'price') return null
  const discounts = (Object.keys(EDITOR_DISCOUNTS) as Array<keyof typeof EDITOR_DISCOUNTS>).map(key => form.direct_discounts[key] ?? 0)
  return JSON.stringify([productId.value, 'price', form.variants[0]?.price_major.trim(), form.weekend_price_major.trim(), discounts])
})
// A saved change can still owe its Airbnb update. Replay the submitted body,
// including its original version, even after re-reading the saved listing.
const stayDefaultAttempt = shallowRef<{ intent: string; body: ReturnType<typeof payload>; key: string } | null>(null)
const retryStayDefault = computed(() => stayDefaultAttempt.value?.intent === stayDefaultIntent.value ? stayDefaultAttempt.value : null)
const saveDisabled = computed(() => saving.value
  || (homeQuoted.value && !homeLive.value && editorKey.value === 'publication'
    && form.active && ((form.published && !published.value) || product.value?.active === false)
    && (homeQuotePending.value || Boolean(homeQuoteError.value) || !homeQuote.value))
  || (isNew.value
  ? !form.kind || !form.name.trim() || Boolean(creationPriceError.value) || form.kind === 'stay' && (stayIncomplete() || Boolean(locationsError.value))
  : !product.value || Boolean(loadError.value) || !sectionValid.value
    || !retryStayDefault.value && (editVersion.value !== product.value.updated_at || sectionUnchanged.value && !saveError.value)))
const pageTitle = computed(() => isNew.value ? newTitle.value : (experienceEditor.value ? product.value?.name : form.name) || itemLabel.value)
// Saving a draft never makes it publicly available or enables consultations.
const saveLabel = computed(() => isNew.value ? `${creationSubmitted.value && saveError.value ? t('cms.retry_creating') : t('cms.create')} ${creationNoun.value}` : t('cms.save'))

const closeTo = ref<string | null>(null)
async function save(target?: string, concern?: ProductConcern) {
  if (saving.value || saveDisabled.value) return
  closeTo.value = target ?? null
  try { await commit(concern) } finally { closeTo.value = null }
}

async function commit(concern?: ProductConcern) {
  const id = locationId.value
  const removesOnlineScope = locationScope.value === 'online' && (concern === 'location' && !form.held_online || concern === 'enabled' && !form.bookable)
  const submitted = !isNew.value && baselineFormSnapshot.value ? cloneFnJSON(form) : null
  const baseline = submitted ? JSON.parse(baselineFormSnapshot.value!) as ProductForm : null
  const draftVersion = editVersion.value
  const scheduleDraft = typeof concern === 'number' ? schedule.value.map(slot => ({ ...slot })) : null
  const bookingEdit = concern !== undefined && (typeof concern === 'number' || ![
    'publication-visibility', 'publication-availability', 'house-rules', 'additional-rules', 'arrival-time',
  ].includes(concern) && !isSafetyConcern(concern))
  const keepVersion = bookingEdit || concern === undefined && (!stayEditor.value || ['description', 'attributes', 'internal-name', 'name'].includes(editorKey.value ?? ''))
  const preserveMainRules = editorKey.value === 'house-rules' && (concern === 'additional-rules' || concern === 'arrival-time')
  function restoreDetails(keys: readonly string[]) {
    if (!submitted) return
    for (const key of keys) {
      const value = submitted.details[key]
      if (value === undefined) Reflect.deleteProperty(form.details, key)
      else form.details[key] = value
    }
  }
  function restoreDraft() {
    if (!submitted || !baseline) return
    for (const key of Object.keys(submitted) as Array<keyof ProductForm>) {
      if (key !== 'details' && JSON.stringify(submitted[key]) !== JSON.stringify(baseline[key])) Object.assign(form, { [key]: submitted[key] })
    }
    restoreDetails([...new Set([...Object.keys(submitted.details), ...Object.keys(baseline.details)])].filter(key =>
      JSON.stringify(submitted.details[key]) !== JSON.stringify(baseline.details[key])))
    if (scheduleDraft) schedule.value = scheduleDraft
    if (keepVersion) editVersion.value = draftVersion
  }
  saving.value = true
  saveError.value = null
  try {
    let savedEditor: Awaited<ReturnType<typeof patchProduct>> | undefined
    if (isNew.value) {
      // A service is created with the page that shows it, in one write: the
      // name is the page's first title, the server gives it a free
      // /services/<slug>, and nothing else is invented for it. It starts
      // sale-inactive, the page and the offer drafted before anything is sold.
      // The key makes a retry after a lost response return this product
      // rather than a second.
      // Once submitted, the same authored input is retained even if the response
      // is lost; retrying must reuse its key rather than describe another item.
      creationSubmitted.value = true
      const created = await dashboardApi(`/api/editor/organizations/${organizationId}/products`, {
        method: 'POST',
        body: {
          ...payload(),
          ...(creationPrice.value.trim() ? { variants: [{ name: form.name.trim(), prices: [{ unit_amount: majorAmountToMinor(creationPrice.value.trim(), currency), currency, location_id: priceLocationId() }] }] } : {}),
          ...(form.kind === 'service' ? { active: false } : {}),
          placement: { location_id: id, ...(createCollectionId.value ? { collection_id: createCollectionId.value } : {}),
            ...(form.image_asset_id ? { image_asset_id: form.image_asset_id } : {}) },
          idempotency_key: createKey.value,
        },
        validate: (value): value is { success: true; product: Product; editor?: DashboardDocumentLink } =>
          isOne(value) && (value.product.kind === 'stay' || 'editor' in value && isRecord(value.editor)
            && typeof value.editor.to === 'string' && value.editor.to.startsWith('/dashboard/') && dashboardDocumentReferenceSchema.safeParse(value.editor.document).success),
      })
      // A business's first stay product gives it `stays`, which the dashboard context carries.
      if (form.kind === 'stay' && !dashboard.hasFeature('stays')) await dashboard.refresh()
      // The record it became, not the `new` form it was, so Back from a saved
      // product goes to Catalog and never to an empty Add screen.
      commitNavigation = true
      try {
        const destination = created.editor?.to ?? router.resolve({
          path: `${catalogPath.value}/${created.product.id}`, query: { location_id: created.product.stay?.location_id, kind: 'stay' },
        }).fullPath
        const navigation = await navigateTo(destination, { replace: true })
        if (isNavigationFailure(navigation)) throw navigation
      } finally { commitNavigation = false }
      clearNuxtState([draftKey, createKeyName, `${draftKey}:submitted`, `${draftKey}:photo`, `${draftKey}:price`])
      return
    }
    if (concern === 'publication-visibility') {
      await savePublication()
    } else if (concern === 'publication-availability') {
      savedEditor = await patchProduct({ active: form.active })
    } else if (concern === 'house-rules' || concern === 'additional-rules' || concern === 'arrival-time' || isSafetyConcern(concern)) {
      savedEditor = await patchProduct(payload(concern))
    } else if (concern !== undefined) {
      await saveBooking(concern)
    } else {
      const intent = stayDefaultIntent.value
      const attempt = intent === null ? null : retryStayDefault.value ?? {
        intent, body: cloneFnJSON({ ...payload(), updated_at: editVersion.value! }), key: crypto.randomUUID(),
      }
      if (attempt) stayDefaultAttempt.value = attempt
      savedEditor = await patchProduct(attempt?.body ?? payload(), attempt?.key)
      if (attempt) stayDefaultAttempt.value = null
    }
    if (removesOnlineScope) {
      const result = await navigateTo({ path: route.path, query: { ...route.query, location_id: undefined }, hash: route.hash }, { replace: true })
      if (isNavigationFailure(result)) throw result
      if (closeTo.value) {
        const destination = router.resolve(closeTo.value)
        closeTo.value = router.resolve({ path: destination.path, query: { ...destination.query, location_id: undefined }, hash: destination.hash }).fullPath
      }
    }
    if (savedEditor) {
      const saved = savedEditor.product
      noteAirbnbUnsynced(saved.airbnb_unsynced)
      loaded.value = { product: saved, collections: savedEditor.collections, previewToken: savedEditor.preview_token,
        previewUrl: savedEditor.preview_url, publicUrl: savedEditor.public_url,
        publicUrls: savedEditor.public_urls, hostProfilePublished: savedEditor.host_profile_published, offering: savedEditor.offering, field_documents: savedEditor.field_documents, locations: savedEditor.locations, assignedMemberName: savedEditor.assigned_member_name, agreementTemplate: isAgreementTemplateRead(savedEditor) ? savedEditor : null, airbnbAssistants: savedEditor.airbnb_assistants }
      editVersion.value = saved.updated_at
      const held = realtime.held.begin(`website:${productReadKey.value}`, businessChanged)
      realtime.held.hold(held, loaded.value, Date.now() + 30_000, 16)
      if (saved.kind === 'stay') {
        for (const kind of ['all', 'stay']) {
          const view = useNuxtData<{ screen: CatalogScreen }>(`dashboard-catalog:${organizationId}:${kind}`).data
          if (view.value) view.value = { ...view.value, screen: { ...view.value.screen,
            rows: view.value.screen.rows.map(row => row.id === saved.id ? { ...row, label: saved.stay!.internal_name } : row) } }
        }
      }
    } else await reload()
    if (product.value) loadForm(product.value)
    if (preserveMainRules && submitted) {
      restoreDetails(mainHouseRuleKeys)
      if (baseline && submitted.max_guests !== baseline.max_guests) form.max_guests = submitted.max_guests
    }
    if (bookingEdit) await reloadSchedule()
    if (!closeTo.value || router.resolve(closeTo.value).fullPath !== router.currentRoute.value.fullPath) {
      const result = await (closeTo.value ? navigateTo(closeTo.value) : level.close())
      if (isNavigationFailure(result)) throw result
    }
  } catch (error) {
    saveError.value = getErrorMessage(error, t('cms.failed_to_save_value_1', { value_1: itemLabel.value.toLowerCase() }))
    // Only the canonical planner can prove the request never reached its write.
    // A lost response keeps the original creation intent and key.
    if (isNew.value && error instanceof ApiClientError
      && (error.data.mutation_applied === false || isRecord(error.data.data) && error.data.data.mutation_applied === false)) {
      creationSubmitted.value = false
      createKey.value = crypto.randomUUID()
    }
    if (submitted || error instanceof ApiClientError && (error.data.committed === true || (isRecord(error.data.data) && error.data.data.committed === true))) {
      try {
        await reload()
        if (scheduleDraft) await reloadSchedule()
      } catch (readError) { saveError.value += ` ${getErrorMessage(readError, t('cms.the_saved_listing_could_not_be_read_again'))}` }
      restoreDraft()
    }
  } finally {
    saving.value = false
  }
}

/** Whether the website shows it. The sale and every location are their own writes. */
async function savePublication() {
  await dashboardApi(`/api/editor/organizations/${organizationId}/products/${productId.value}/publication`, {
    method: 'PUT', body: { published: form.published }, validate: isRecord,
  })
}

/** An optional whole number as the writer reads it: empty is null. */
const optionalCount = (value: string) => value.trim() ? Number(value) : null

/** Each focused editor writes only the setting its caller named. */
async function saveBooking(concern: BookingConcern) {
  if (typeof concern === 'number') return saveSchedule(concern)
  const url = `/api/editor/organizations/${organizationId}/products/${productId.value}/booking`
  if (concern === 'enabled' && !form.bookable) {
    await dashboardApi(url, { method: 'DELETE', validate: isRecord })
    return
  }
  const seatings = { duration_minutes: Number(form.booking_duration), seating_interval_minutes: Number(form.seating_interval) }
  const body = concern === 'duration' ? { duration_minutes: Number(form.booking_duration) }
    : concern === 'seatings' ? seatings
    // Turning bookings on names who handles them, and a table how it is seated.
    : concern === 'enabled' ? { scheduling_mode: form.scheduling_mode, assigned_member_id: form.assigned_member_id, ...(product.value?.kind === 'table' ? seatings : {}) }
    : concern === 'capacity' ? { default_capacity: form.booking_capacity.trim() ? Number(form.booking_capacity) : null }
    : concern === 'confirmation' ? { confirmation_mode: form.confirmation_mode }
    : concern === 'notice' ? { advance_notice_minutes: form.advance_notice_minutes }
    : concern === 'assignment' ? { scheduling_mode: form.scheduling_mode, assigned_member_id: form.assigned_member_id }
    : concern === 'payment' ? { online_payment_required: form.online_payment_required, payment_basis: form.payment_basis, payment_min_party_size: optionalCount(form.payment_min_party_size), ...(form.online_payment_required ? prepayment() : {}) }
    : concern === 'party' ? { party_size_min: optionalCount(form.party_size_min), party_size_max: optionalCount(form.party_size_max) }
    : concern === 'guest-terms' ? { minimum_guest_age: optionalCount(form.minimum_guest_age), accessibility_contact_required: form.accessibility_contact_required, deposit_minor: requiredDeposit() }
    : concern === 'location' ? { held_online: form.held_online }
    : {}
  await dashboardApi(url, { method: 'PUT', body, validate: isRecord })
}

// ── Editing the weekly schedule ─────────────────────────
// Product owns duration and guest limits; the weekly schedule owns start times.
const WEEKDAYS = [
  { value: 1, get label() { return t('cms.monday') } }, { value: 2, get label() { return t('cms.tuesday') } }, { value: 3, get label() { return t('cms.wednesday') } },
  { value: 4, get label() { return t('cms.thursday') } }, { value: 5, get label() { return t('cms.friday') } }, { value: 6, get label() { return t('cms.saturday') } }, { value: 0, get label() { return t('cms.sunday') } },
]
function slotsFor(weekday: number) {
  return schedule.value.filter(slot => slot.weekday === weekday)
}
function addSlot(weekday: number) {
  schedule.value.push({ weekday, start_time: '' })
}
function removeSlot(slot: ScheduleSlotDraft) {
  schedule.value = schedule.value.filter(entry => entry !== slot)
}

/** Replace this weekday while retaining the other days read from the canonical writer. */
async function saveSchedule(weekday: number) {
  const id = locationId.value
  if (scheduleError.value || !scheduleData.value) throw new Error(t('cms.load_the_schedule_before_saving_times'))
  const day = slotsFor(weekday)
  if (!day.every(scheduleSlotValid) || new Set(day.map(slot => slot.start_time.trim())).size !== day.length) throw new Error(t('cms.choose_a_different_valid_start_time_for_each_session'))
  const { rules } = await dashboardApi(`${scheduleUrl()}?location_id=${encodeURIComponent(id ?? 'online')}`, { validate: isRuleList })
  const slots = [...rules.filter(rule => rule.weekday !== weekday).map(rule => ruleWrite(ruleDraft(rule))), ...day.map(ruleWrite)]
  await dashboardApi(scheduleUrl(), { method: 'PUT', body: { location_id: id, slots }, validate: isRecord })
}

/** A cancelled leaf puts the loaded product back before it closes. */
function revert(concern?: 'additional-rules' | 'arrival-time' | StaySafetySection) {
  saveError.value = null
  if (isSafetyConcern(concern)) {
    if (concern === 'devices' && product.value?.stay) form.stay_amenity_answers = product.value.stay.amenity_answers.map(answer => ({ ...answer }))
    for (const key of staySafetySectionKeys(concern)) {
      const value = product.value?.details[key]
      if (value === undefined) Reflect.deleteProperty(form.details, key)
      else form.details[key] = value
    }
    return
  }
  if (concern === 'arrival-time') {
    form.check_in_time = product.value?.stay?.check_in_time ?? ''
    form.check_in_end_time = product.value?.stay?.check_in_end_time ?? ''
    form.check_out_time = product.value?.stay?.check_out_time ?? ''
    return
  }
  if (concern === 'additional-rules') {
    const value = product.value?.details.house_rules
    if (value === undefined) Reflect.deleteProperty(form.details, 'house_rules')
    else form.details.house_rules = value
    return
  }
  photoError.value = null
  revertArrival()
  if (product.value) loadForm(product.value)
  schedule.value = savedSchedule.value.map(slot => ({ ...slot }))
}

/**
 * A service that has no page yet gets one, bound to it in the same write: its
 * name as the first title and its slug under /services/. The page writer
 * refuses a path somebody already holds, and that refusal is shown.
 */
async function createPage() {
  const row = product.value
  if (!row || row.page) return
  saving.value = true
  saveError.value = null
  try {
    const created = await dashboardApi(`/api/editor/organizations/${organizationId}/pages`, {
      method: 'POST',
      body: { product_id: row.id, path: `/services/${row.slug}`, title: row.name, page_type: 'recipe', recipe: 'service-detail', blocks: [] },
      validate: (value: unknown): value is { page: { id: string } } => isRecord(value) && isRecord(value.page) && typeof value.page.id === 'string',
    })
    await reload()
    if (product.value) loadForm(product.value)
    // The page is edited where every page is.
    await navigateTo(`/dashboard/${String(route.params.org_slug)}/website/pages/${encodeURIComponent(created.page.id)}`)
  } catch (error) {
    saveError.value = getErrorMessage(error, t('cms.failed_to_create_the_page'))
  } finally {
    saving.value = false
  }
}

async function setPrimaryImage(assetId: string | null) {
  photoError.value = null
  try {
    await dashboardApi(`/api/editor/organizations/${organizationId}/media/placements`, {
      method: 'PUT',
      body: { placement: { owner_type: 'product', owner_id: productId.value, slot: 'image' }, asset_id: assetId },
      validate: isRecord,
    })
    form.image_asset_id = assetId
    await reload()
    if (product.value) loadForm(product.value)
  } catch (error) {
    photoError.value = getErrorMessage(error, t('cms.failed_to_update_the_photo'))
  }
}

/**
 * The photos after the cover are the product's ordered `gallery`. Each change
 * is saved as it is made, through the same placement operations every other
 * gallery uses, and the product is read again so the list is the server's.
 */
const choosingGalleryPhoto = ref(false)
const galleryRows = computed<GalleryMediaItem[]>(() => [
  ...(product.value?.gallery ?? []).map(asset => ({ _key: asset.asset_id, asset_id: asset.asset_id, url: asset.public_url, thumbnail_url: asset.thumbnail_url, kind: asset.kind })),
  ...(choosingGalleryPhoto.value ? [{ _key: 'new', asset_id: null }] : []),
])
const galleryPlacement = () => ({ owner_type: 'product', owner_id: productId.value, slot: 'gallery' })
const isPlacementResponse = (value: unknown): value is { asset_ids: string[] } => isRecord(value) && Array.isArray(value.asset_ids)

async function changeGallery(change: () => Promise<void>) {
  photoError.value = null
  try {
    await change()
  } catch (error) {
    photoError.value = getErrorMessage(error, t('cms.failed_to_update_the_media'))
  }
  choosingGalleryPhoto.value = false
  // Whatever the outcome: a failed change may have made part of its writes.
  try {
    await reload()
    if (product.value) loadForm(product.value)
  } catch (error) {
    photoError.value ??= getErrorMessage(error, t('cms.failed_to_read_the_media_again'))
  }
}

function galleryCall(action: 'attach' | 'remove' | 'reorder', body: Record<string, unknown>) {
  return dashboardApi(`/api/editor/organizations/${organizationId}/media/placements/${action}`, {
    method: 'POST', body: { placement: galleryPlacement(), ...body }, validate: isPlacementResponse,
  })
}

function addGalleryRow() {
  choosingGalleryPhoto.value = true
}

async function setGalleryAsset(index: number, asset: { asset_id: string } | null) {
  const rows = galleryRows.value
  const replaced = rows[index]?.asset_id ?? null
  const next = rows[index + 1]?.asset_id ?? null
  await changeGallery(async () => {
    if (replaced) await galleryCall('remove', { asset_id: replaced })
    if (!asset) return
    await galleryCall('attach', { asset_id: asset.asset_id })
    // Attaching appends; a replaced photo keeps its place.
    if (replaced && next) await galleryCall('reorder', { moves: [{ asset_id: asset.asset_id, before_asset_id: next }] })
  })
}

async function removeGalleryPhoto(index: number) {
  const assetId = galleryRows.value[index]?.asset_id ?? null
  if (!assetId) {
    choosingGalleryPhoto.value = false
    return
  }
  await changeGallery(async () => { await galleryCall('remove', { asset_id: assetId }) })
}

async function moveGalleryPhoto(from: number, to: number) {
  const ids = (product.value?.gallery ?? []).map(asset => asset.asset_id)
  const moved = ids[from]
  const anchor = ids[to]
  if (!moved || !anchor || from === to) return
  await changeGallery(async () => {
    await galleryCall('reorder', { moves: [to < from ? { asset_id: moved, before_asset_id: anchor } : { asset_id: moved, after_asset_id: anchor }] })
  })
}

// Stay photo operations own the complete cover/gallery arrangement. The
// independent Product read below is also the source for the listing summaries
// and the guest page, rather than retaining a second photo list from a write.
const stayPhotoUrl = () => `/api/dashboard/stay-homes/${encodeURIComponent(productId.value)}/photos`
const isStayPhotoMutation = (value: unknown): value is { home: { product_id: string; photos: unknown[] } } =>
  isRecord(value) && isRecord(value.home) && value.home.product_id === productId.value && Array.isArray(value.home.photos)
/** A change to the listing's photos, which Airbnb does not get from Blawby. */
const isStayPhotoChange = (value: unknown): value is { home: { product_id: string; photos: unknown[] }; airbnb_unsynced: AirbnbUnsynced } =>
  isStayPhotoMutation(value) && isAirbnbUnsynced((value as Record<string, unknown>).airbnb_unsynced)

async function changeStayPhotos(change: () => Promise<unknown>): Promise<boolean> {
  if (saving.value) return false
  saving.value = true
  photoError.value = null
  let changed = false
  try {
    if (product.value?.kind !== 'stay' || loadError.value) throw new Error(t('cms.load_this_listing_before_changing_its_photos'))
    try {
      await change()
      changed = true
    } catch (error) {
      photoError.value = getErrorMessage(error, t('cms.the_photos_could_not_be_saved'))
    }
    // Publication can fail after a placement committed. Re-read in either
    // case, while keeping the submitted draft and the original failure.
    try {
      await reload()
    if (product.value) loadForm(product.value)
    } catch (error) {
      const reason = getErrorMessage(error, t('cms.read_failed'))
      photoError.value = photoError.value ? t('cms.value_1_the_photos_could_not_be_read_again_value_2', { value_1: photoError.value, value_2: reason }) : t('cms.the_photos_could_not_be_read_again_value_1', { value_1: reason })
    }
    return changed && !photoError.value
  } catch (error) {
    photoError.value = getErrorMessage(error, t('cms.the_photos_could_not_be_saved'))
    return false
  } finally {
    saving.value = false
  }
}

async function addStayPhoto(assetId: string, roomId?: string) {
  return await changeStayPhotos(async () => {
    if (photoAssets.value.some(photo => photo.asset_id === assetId)) throw new Error(t('cms.this_photo_is_already_on_the_listing'))
    noteAirbnbUnsynced((await dashboardApi(stayPhotoUrl(), { method: 'POST', body: { asset_id: assetId, ...(roomId ? { room_id: roomId } : {}) }, validate: isStayPhotoChange })).airbnb_unsynced)
  })
}

async function reorderStayPhotos(photoIds: string[]) {
  return await changeStayPhotos(async () => noteAirbnbUnsynced((await dashboardApi(stayPhotoUrl(), {
    method: 'PUT', body: { photo_ids: photoIds }, validate: isStayPhotoChange,
  })).airbnb_unsynced))
}

async function describeStayPhoto(photoId: string, text: string) {
  return await changeStayPhotos(async () => noteAirbnbUnsynced((await dashboardApi(`${stayPhotoUrl()}/${encodeURIComponent(photoId)}`, {
    method: 'PATCH', body: { alt_text: text.trim() || null }, validate: isStayPhotoChange,
  })).airbnb_unsynced))
}

async function removeStayPhotos(photoIds: string[]) {
  return await changeStayPhotos(async () => {
    // Each deletion reads the remaining canonical order; concurrent deletes
    // would race their whole-list replacements against one another.
    let unsynced: AirbnbUnsynced = []
    for (const photoId of photoIds) unsynced = (await dashboardApi(`${stayPhotoUrl()}/${encodeURIComponent(photoId)}`, { method: 'DELETE', validate: isStayPhotoChange })).airbnb_unsynced
    noteAirbnbUnsynced(unsynced)
  })
}

const stayRoomsUrl = () => `/api/dashboard/stay-homes/${encodeURIComponent(productId.value)}/rooms`

async function createStayPhotoRoom(type: StayPhotoRoomType): Promise<StayPhotoRoom | null> {
  let roomId: string | null = null
  if (!await changeStayPhotos(async () => {
    const result = await dashboardApi(stayRoomsUrl(), {
      method: 'POST', body: { type },
      validate: (value: unknown): value is { home: { product_id: string; photos: unknown[] }; room: { id: string } } =>
        isRecord(value) && isRecord(value.room) && typeof value.room.id === 'string' && isStayPhotoMutation(value),
    })
    roomId = result.room.id
  })) return null
  const room = photoRooms.value.find(entry => entry.id === roomId)
  if (!room) {
    photoError.value = t('cms.the_room_was_added_but_it_could_not_be_read_again')
    return null
  }
  return room
}

async function deleteStayPhotoRoom(roomId: string) {
  return await changeStayPhotos(async () => await dashboardApi(`${stayRoomsUrl()}/${encodeURIComponent(roomId)}`, { method: 'DELETE', validate: isStayPhotoMutation }))
}

async function updateStayPhotoRoom(roomId: string, patch: Pick<StayPhotoRoom, 'details_version'> & Partial<Pick<StayPhotoRoom, 'sleeping_arrangements' | 'private_attached_bathroom' | 'amenities'>> & { accessibility?: StayRoomAccessibility }) {
  const { details_version, ...details } = patch
  return await changeStayPhotos(async () => await dashboardApi(`${stayRoomsUrl()}/${encodeURIComponent(roomId)}`, {
    method: 'PATCH', body: { expected_details_version: details_version, ...details }, validate: isStayPhotoMutation,
  }))
}

async function updateStayAccessibility(accessibility: StayHomeAccessibility, expectedUpdatedAt: string) {
  return await changeStayPhotos(async () => await dashboardApi(`${arrivalUrl()}/accessibility`, {
    method: 'PATCH', body: { updated_at: expectedUpdatedAt, accessibility },
    validate: (value: unknown): value is { home: { product_id: string; photos: unknown[]; accessibility: StayHomeAccessibility[] } } => {
      if (!isRecord(value) || !isRecord(value.home)) return false
      const home = value.home
      return isStayPhotoMutation(value) && Array.isArray(home.accessibility)
        && home.accessibility.length === Object.keys(stayHomeAccessibilityDefinitions(locale.value)).length
        && home.accessibility.every((answer, index) => isStayHomeAccessibility(answer) && answer.feature === Object.keys(stayHomeAccessibilityDefinitions(locale.value))[index])
    },
  }))
}

async function moveStayPhotos(photos: Array<{ photo_id: string; expected_room_id: string | null }>, target: { room_id: string | null } | { new_room_type: StayPhotoRoomType }) {
  return await changeStayPhotos(async () => noteAirbnbUnsynced((await dashboardApi(`${stayPhotoUrl()}/move`, { method: 'PUT', body: { ...target, photos }, validate: isStayPhotoChange })).airbnb_unsynced))
}

// ── Localization ────────────────────────────────────────
/**
 * Which fields can be translated comes from the tenant's own definitions, so
 * shared named fields supply the same types and labels as the source editor.
 */
const productLocalizationFields = computed(() => {
  const row = product.value
  const fields: Array<{ key: string, label: string, source: string | readonly string[] | null | undefined, kind?: 'string-list', multiline?: boolean, rows?: number }> = [
    { key: 'name', get label() { return t('cms.name') }, source: row?.name },
    { key: 'description', get label() { return t('cms.description') }, source: row?.description, multiline: true, rows: 4 },
  ]
  for (const definition of definitions.value) {
    if (!definition.localizable) continue
    const handle = productDetailKey(definition)
    const value = row?.details[handle]
    fields.push({
      key: `detail:${handle}`,
      label: definition.name,
      source: Array.isArray(value) ? value : typeof value === 'string' ? value : null,
      kind: definition.value_type === 'list.single_line_text' ? 'string-list' : undefined,
      multiline: definition.value_type === 'multi_line_text',
    })
  }
  return fields
})

const organizationLocalizationSettingsPath = computed(() => `/dashboard/${route.params.org_slug}/website/preferences/localization`)

function isProductLocalizationResponse(value: unknown): value is { localization: { values: Record<string, unknown> } } {
  return isRecord(value) && isRecord(value.localization) && isRecord(value.localization.values)
}

let productLocalizationState: { productId: string; locale: string; values: Record<string, unknown> } | null = null
let productLocalizationGeneration = 0
async function loadProductLocalization(locale: string): Promise<Record<string, unknown>> {
  const generation = ++productLocalizationGeneration
  const requestedProductId = productId.value
  productLocalizationState = null
  try {
    const response = await dashboardApi<{ localization: { values: Record<string, unknown> } }>(
      `/api/editor/organizations/${organizationId}/localization/product/${productId.value}/${encodeURIComponent(locale)}`,
      { validate: isProductLocalizationResponse },
    )
    if (generation === productLocalizationGeneration) productLocalizationState = { productId: requestedProductId, locale, values: structuredClone(response.localization.values) }
    const values = { ...response.localization.values }
    const details = isRecord(values.details) ? values.details : {}
    for (const [handle, value] of Object.entries(details)) values[`detail:${handle}`] = value
    delete values.details
    return values
  } catch (cause) {
    const statusCode = isRecord(cause) && typeof cause.statusCode === 'number' ? cause.statusCode : null
    if (statusCode === 404) {
      if (generation === productLocalizationGeneration) productLocalizationState = { productId: requestedProductId, locale, values: {} }
      return {}
    }
    throw cause
  }
}

async function saveProductLocalization(locale: string, submitted: Record<string, unknown>): Promise<void> {
  const row = product.value
  if (!row) throw new Error(t('cms.the_value_1_is_unavailable', { value_1: itemLabel.value.toLowerCase() }))
  const state = productLocalizationState
  if (!state || state.productId !== row.id || state.locale !== locale) throw new Error(t('cms.choose_the_language_again_before_saving'))
  const values = Object.fromEntries(['name', 'description', 'marketing_features', 'unit_label', 'details', 'questions']
    .filter(key => Object.hasOwn(state.values, key)).map(key => [key, structuredClone(state.values[key])]))
  const details = isRecord(values.details) ? values.details : {}
  // Only the displayed fields are changed. The resource writer replaces the
  // snapshot, so hidden translations and explicit empty values must travel too.
  for (const field of productLocalizationFields.value) {
    const detail = field.key.startsWith('detail:')
    const key = detail ? field.key.slice('detail:'.length) : field.key
    const target = detail ? details : values
    const value = submitted[field.key]
    if (typeof value === 'string' && value.trim() || Array.isArray(value) && value.length) target[key] = value
    else {
      const prior = target[key]
      if (typeof prior === 'string' && prior.trim() || Array.isArray(prior) && prior.length) Reflect.deleteProperty(target, key)
    }
  }
  if (Object.keys(details).length || Object.hasOwn(values, 'details')) values.details = details
  const response = await dashboardApi(`/api/editor/organizations/${organizationId}/localization/product/${row.id}/${encodeURIComponent(locale)}`, {
    method: 'PUT',
    body: { values },
    validate: isProductLocalizationResponse,
  })
  productLocalizationState = { productId: row.id, locale, values: structuredClone(response.localization.values) }
}

useSeoMeta({ title: () => `${pageTitle.value} | Blawby Dashboard`, robots: 'noindex, nofollow' })
provide(productEditorKey, {
  fieldDocuments,
  reload,
  form,
  assignmentSummary: computed(assignmentSummary),
  bookingCopy,
  managesCatalog,
  product,
  agreementTemplate: computed(() => loaded.value?.agreementTemplate ?? null),
  published,
  bookingOffering,
  itemLabel,
  currency,
  organizationId,
  locationId,
  location,
  stayLocation,
  stayLocationError,
  organizationLocations,
  allOrganizationLocations: computed(() => allOrganizationLocations.value),
  organizationLocationsError: computed(() => locationsError.value ? getErrorMessage(locationsError.value, t('cms.locations_could_not_be_loaded')) : null),
  collections,
  sectionPath,
  definitions: computed(() => definitions.value.filter(field => !(STAY_HOUSE_RULE_DETAIL_KEYS as readonly string[]).includes(field.key) && !(STAY_SAFETY_DETAIL_KEYS as readonly string[]).includes(field.key))),
  isNew,
  loadPending,
  loadError,
  sectionLabels,
  saving,
  saveError,
  photoError,
  saveLabel,
  saveDisabled,
  stayHasNightlyPrice,
  stayHostProfilePublished,
  homeQuotePending,
  homeQuoteError,
  propertyTypeErrors,
  setPrimaryImage,
  galleryRows,
  addGalleryRow,
  setGalleryAsset,
  removeGalleryPhoto,
  moveGalleryPhoto,
  photoAssets,
  photoRooms,
  createStayPhotoRoom,
  updateStayPhotoRoom,
  updateStayAccessibility,
  deleteStayPhotoRoom,
  moveStayPhotos,
  addStayPhoto,
  reorderStayPhotos,
  describeStayPhoto,
  removeStayPhotos,
  createPage,
  setDetail,
  textValue,
  weekdays: WEEKDAYS,
  scheduleError,
  reloadSchedule,
  savedSlotsFor,
  slotsFor,
  addSlot,
  removeSlot,
  revert,
  save,
  arrivalHome,
  arrivalDraft,
  arrivalError,
  arrivalManage,
  arrivalChanged,
  refreshArrival: async () => { await refreshArrival() },
  saveArrival,
  saveQuestions,
})
</script>
