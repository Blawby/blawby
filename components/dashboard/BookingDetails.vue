<template>
  <DashboardIndexPanel :id="stay ? 'stay-details' : personalScope ? 'account-booking-details' : 'booking-details'" :title="pageTitle" column="record">
    <template #right>
      <UButton v-if="closeTo" :to="closeTo" icon="i-lucide-x" color="neutral" variant="soft" :aria-label="stay ? $t('cms.close_stay_details') : $t('cms.close_booking_details')" />
    </template>
    <UAlert v-if="error" color="error" variant="soft" :title="$t('cms.booking_details_could_not_be_loaded')" :description="getErrorMessage(error, $t('cms.booking_request_failed'))" />
    <div v-else class="min-w-0 [overflow-wrap:anywhere]">
      <UAlert v-if="actionError" class="mb-5" color="error" variant="soft" icon="i-lucide-circle-alert" :description="actionError" />
      <template v-if="booking || stay">
        <UButton v-if="changeRetry" class="mb-5" :label="$t('cms.retry_update')" color="neutral" variant="outline" :disabled="busy !== null" @click="answerStayChange(changeRetry.messageId, changeRetry.decision)" />
        <DashboardSurface v-for="change in pendingChanges" :key="change.id" :presentation="dashboardPresentation" class="mb-5" :aria-labelledby="`change-title-${change.id}`" data-testid="booking-change-request">
          <h3 :id="`change-title-${change.id}`" class="font-semibold text-highlighted">{{ t('booking.change_review') }}</h3>
          <p v-if="change.requested_by === 'guest'" class="mt-1 text-sm text-muted">{{ t('booking.change_requested_by_guest', { guest: detail?.guest_name, channel: 'Airbnb' }) }}</p>
          <div class="mt-4 grid grid-cols-2 gap-4 text-sm">
            <div v-for="{ label, terms } in [{ label: 'booking.change_before', terms: change.before }, { label: 'booking.change_proposed', terms: change.after }]" :key="label">
              <h4 class="font-medium text-highlighted">{{ t(label) }}</h4>
              <dl class="mt-2 space-y-2">
                <div><dt class="sr-only">{{ $t('cms.dates') }}</dt><dd>{{ terms.dates }}</dd></div>
                <div><dt class="text-muted">{{ t('stay.guests') }}</dt><dd>{{ terms.guests }}</dd></div>
                <div><dt class="text-muted">{{ t('booking.change_total') }}</dt><dd>{{ terms.total }}</dd></div>
              </dl>
            </div>
          </div>
          <p class="mt-4 text-sm text-muted">{{ t(change.requested_by === 'guest' ? 'booking.change_guest_waiting' : 'booking.change_host_waiting', { channel: 'Airbnb' }) }}</p>
          <div v-if="change.requested_by === 'guest'" class="mt-4 flex flex-wrap gap-3">
            <UButton :label="t('booking.change_accept')" :loading="busy === `accept-${change.id}`" :disabled="busy !== null" @click="answerStayChange(change.id, 'accept')" />
            <UButton :label="t('booking.change_decline')" color="neutral" variant="outline" :loading="busy === `decline-${change.id}`" :disabled="busy !== null" @click="answerStayChange(change.id, 'decline')" />
          </div>
        </DashboardSurface>
        <!-- A stay on nights an earlier stay holds is the host's to resolve; it reads so until one of them moves or is cancelled. -->
        <UAlert
          v-if="detail?.overbooked"
          class="mb-5"
          color="error"
          icon="i-lucide-triangle-alert"
          :title="$t('cms.overbooked')"
          :description="detail.owner === 'channel' ? $t('cms.value_1_confirmed_this_stay_on_nights_another_stay_holds_cancel_this', { value_1: channelName, value_2: channelName }) : $t('cms.this_stay_is_on_nights_another_stay_holds_change_or_cancel')"
        />
        <UAlert v-if="!personalScope && guest.state === 'missing'" class="mb-5" color="error" variant="soft" icon="i-lucide-circle-alert" :title="$t('cms.guest_name_missing')" :description="$t('cms.this_reservation_requires_a_guest_name')" />
        <p v-if="changeResult" class="mb-4 text-sm text-highlighted" role="status">{{ changeResult }}</p>
        <UAlert
          v-if="booking?.pending_change"
          class="mb-5"
          data-testid="booking-change-request"
          color="info"
          variant="soft"
          icon="i-lucide-clock"
          :title="personalScope ? $t('cms.value_1_requested_a_change', { value_1: booking.organization_name }) : $t('cms.change_requested')"
          :actions="personalScope ? [
            { label: $t('cms.accept'), color: 'neutral' as const, loading: answering === 'accept', disabled: answering !== null, onClick: () => answerChange('accept') },
            { label: $t('cms.decline'), color: 'neutral' as const, variant: 'soft' as const, loading: answering === 'decline', disabled: answering !== null, onClick: () => answerChange('decline') },
          ] : undefined"
        >
          <template #description>
            <div class="mt-2 grid grid-cols-2 gap-4">
              <div v-for="{ label, terms } in [{ label: 'booking.change_before', terms: booking.pending_change.before }, { label: 'booking.change_proposed', terms: booking.pending_change.after }]" :key="label">
                <p class="font-medium text-highlighted">{{ t(label) }}</p>
                <p>{{ terms.when_label }}</p>
                <p>{{ terms.location_title }}</p>
                <p>{{ terms.party_size }} {{ terms.party_size === 1 ? recordCopy?.guestLabel : recordCopy?.guestsLabelPlural }}</p>
                <p>{{ terms.assigned_member_name ?? t('booking.change_unassigned') }}</p>
              </div>
            </div>
            <p class="mt-2">{{ personalScope ? $t('cms.your_booking_stays_unchanged_until_you_accept') : $t('cms.waiting_for_value_1_to_respond', { value_1: firstName(booking.guest_name ?? '') }) }}</p>
          </template>
        </UAlert>

        <section v-if="panel" data-testid="reservation-panel">
          <UCarousel
            v-if="panel.photos.length"
            v-slot="{ item }"
            :items="panel.photos"
            :arrows="panel.photos.length > 1"
            :dots="panel.photos.length > 1"
            :prev="photoArrow"
            :next="photoArrow"
            :ui="{ viewport: 'rounded-2xl', container: 'ms-0', item: 'ps-0', prev: 'start-4 sm:start-4', next: 'end-4 sm:end-4', dots: 'bottom-3 gap-1.5', dot: 'size-1.5 bg-white/55 data-[state=active]:bg-white' }"
            :aria-label="$t('site.subnav.photos')"
            class="mb-6"
          >
            <img :src="item" :alt="panel.title ?? ''" class="aspect-[4/3] w-full bg-elevated object-cover">
          </UCarousel>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 class="text-[22px] font-semibold leading-7 tracking-tight text-highlighted">{{ panel.title }}</h2>
            <UBadge v-if="statusLabel" :color="(stay?.status ?? booking?.status) === 'pending' ? 'warning' : 'neutral'" variant="soft" :label="statusLabel" />
          </div>
          <!-- Whether the home is ready for this stay, from the turnover before it. -->
          <p v-if="readiness" class="flex items-center gap-1.5 text-sm" :class="readiness.state === 'ready' ? (readiness.shortage ? 'text-warning' : 'text-success') : readiness.urgent ? 'font-medium text-error' : 'text-muted'" data-testid="stay-readiness">
            <UIcon :name="readiness.state === 'ready' ? 'i-lucide-sparkles' : 'i-lucide-brush-cleaning'" class="size-4" />{{ readiness.label }}
          </p>
          <p v-if="panel.host" class="text-xs text-muted">{{ $t('cms.hosted_by_value_1', { value_1: panel.host.name }) }}</p>
          <p v-if="panel.purchaseDate" class="text-xs text-muted">{{ panel.purchaseDate }}</p>
          <div v-if="recordGuestName" class="mt-4 flex items-center">
            <span class="relative">
              <UAvatar :src="recordGuestImage || undefined" :alt="recordGuestName" :text="recordGuestName.slice(0, 1).toUpperCase()" size="lg" class="bg-accented ring-2 ring-default" :ui="{ fallback: 'font-semibold text-highlighted' }" />
              <ChannelMark v-if="detail" :channel="detail.channel" class="absolute -bottom-1 -right-1 border-2 border-(--ui-bg)" />
            </span>
            <span v-if="partySize > 1" class="-ms-2 flex size-8 items-center justify-center rounded-full bg-accented text-xs font-bold text-highlighted ring-2 ring-default" :aria-label="otherGuestLabel">+{{ partySize - 1 }}</span>
            <UButton v-if="guestManagement?.available.value" type="button" :aria-label="manageGuestsLabel" icon="i-lucide-pencil" color="neutral" variant="outline" size="sm" class="ms-1 size-8 justify-center rounded-full" @click="manageBookingParty" />
          </div>
          <div v-if="manage && hostActions.includes('confirm')" class="mt-5 flex flex-wrap gap-3">
            <UButton color="neutral" size="lg" :label="t('stay.approve_request')" :loading="busy === 'confirm'" :disabled="busy !== null" @click="decide('confirm')" />
            <UButton color="neutral" variant="outline" size="lg" :label="t('stay.decline_request')" :loading="busy === 'reject'" :disabled="busy !== null" @click="decide('reject')" />
          </div>
          <UButton v-if="personalScope && (buyerActions.includes('pay') || buyerActions.includes('view_payment'))"
            class="mt-5" color="neutral" size="lg" :label="t(buyerActions.includes('view_payment') ? 'payment.view_payment' : 'payment.continue_to_pay')" :loading="busy === 'pay'" @click="payForStay" />

          <dl v-if="panel.when.length" class="mt-5 grid grid-cols-2 divide-x divide-default rounded-xl bg-accented/40 p-4">
            <div v-for="entry in panel.when" :key="entry.label" class="min-w-0 first:pe-4 last:ps-4 last:text-right">
              <dt class="text-sm font-semibold text-highlighted">{{ entry.label }}</dt>
              <dd class="mt-0.5 text-xs text-highlighted">{{ entry.value }}</dd>
              <dd v-if="entry.detail" class="mt-0.5 text-xs text-muted">{{ entry.detail }}</dd>
            </div>
          </dl>
          <p v-if="arrivalTime" class="mt-3 text-xs text-muted">{{ $t('cms.arriving_value_1', { value_1: arrivalTime }) }}</p>

          <div v-if="panel.rows.length" class="mt-3">
            <component :is="row.to ? NuxtLink : row.href ? 'a' : 'button'" v-for="row in panel.rows" :key="row.label" :to="row.to" :href="row.href" :type="row.run ? 'button' : undefined" class="flex w-full items-start gap-4 py-3 text-left" @click="row.run?.()">
              <UIcon :name="row.icon" class="mt-0.5 size-5 shrink-0 text-highlighted" />
              <span class="min-w-0 flex-1"><span class="block text-sm font-medium text-highlighted">{{ row.label }}</span><span v-if="row.detail" class="block truncate text-xs text-muted">{{ row.detail }}</span></span>
            </component>
          </div>

          <div v-if="!purchase || recordGuestName" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ purchase ? $t('cms.buyer') : $t('cms.reservation_details') }}</h2>
            <template v-if="panel.guests">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.who_s_coming') }}</h3>
              <component :is="guestDetailLink ? NuxtLink : 'p'" :to="guestDetailLink" class="mt-1 flex justify-between gap-3 text-sm text-muted">
                <span>{{ panel.guests }}</span>
                <UIcon v-if="guestDetailLink" name="i-lucide-chevron-right" class="size-4 shrink-0" />
              </component>
            </template>
            <p v-else-if="purchase && recordGuestName" class="mt-1 text-sm text-muted">{{ recordGuestName }}</p>
            <div v-if="!personalScope && panel.contact.length" class="mt-2">
              <NuxtLink v-for="action in panel.contact" :key="action.label" :to="action.to" :class="rowClass" :data-testid="action.testid">
                <UIcon :name="action.icon" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ action.label }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </NuxtLink>
            </div>
            <template v-if="panel.code">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.confirmation_code') }}</h3>
              <p class="mt-1 text-sm text-muted" :data-testid="stay ? 'stay-confirmation-code' : 'booking-confirmation-code'">{{ panel.code }}</p>
            </template>
            <template v-if="panel.policy">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.cancellation_policy') }}</h3>
              <p class="mt-1 text-sm text-muted">{{ panel.policy }}</p>
              <button v-if="policy?.terms.length || booking?.policy" type="button" class="mt-1 cursor-pointer text-sm font-medium text-highlighted underline" @click="policyOpen = true">{{ $t('cms.read_more') }}</button>
            </template>
            <template v-if="detail?.cancellation_reason">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.cancellation_reason') }}</h3>
              <p class="mt-1 whitespace-pre-wrap text-sm text-muted">{{ detail.cancellation_reason }}</p>
            </template>
            <template v-if="!personalScope && !purchase">
              <NuxtLink v-if="note" :to="{ path: `${editorPath}/private-note`, query: route.query }" :class="rowClass" class="mt-3">
                <UIcon name="i-lucide-sticky-note" class="size-4 shrink-0" />
                <span class="min-w-0 flex-1"><span class="block font-medium">{{ $t('cms.private_note') }}</span><span v-if="note.text" class="block truncate text-xs text-muted">{{ note.text }}</span></span>
                <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </NuxtLink>
            </template>
            <template v-if="booking?.notes">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ personalScope ? $t('cms.your_requests') : $t('cms.requests') }}</h3>
              <p class="mt-1 whitespace-pre-wrap text-sm text-muted">{{ booking.notes }}</p>
            </template>
            <FormAnswersCard :answers="booking?.answers ?? detail?.answers ?? []" :title="personalScope ? $t('cms.your_answers') : undefined" />
            <div v-if="!personalScope && reviewStateLabel" class="mt-5" data-testid="booking-review-state">
              <h3 class="text-sm font-semibold text-highlighted">{{ $t('cms.review_invitation') }}</h3>
              <p class="mt-1 text-sm text-muted">{{ reviewStateLabel }}</p>
            </div>
            <div v-if="panel.actions.length" class="mt-3">
              <component :is="action.to ? NuxtLink : 'button'" v-for="action in panel.actions" :key="action.label" :to="action.to" :type="action.to ? undefined : 'button'" :class="rowClass" :disabled="action.to ? undefined : busy !== null" :data-testid="action.testid" @click="('run' in action) && action.run()">
                <UIcon :name="action.icon" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ action.label }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </component>
            </div>
            <p v-if="channelManaged && detail" class="mt-4 text-sm text-muted"> {{ $t('cms.payments_changes_and_cancellations_for_this_stay_are_managed_on') }} <ULink v-if="detail.channel_booking_url" :to="detail.channel_booking_url" target="_blank" rel="noopener noreferrer" class="text-highlighted underline">{{ channelName }}</ULink><template v-else>{{ channelName }}</template>.
            </p>
          </div>

          <div v-if="showAgreementRow || showDepositRow" id="booking-agreement-section" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ showAgreementRow ? agreementLabelText : depositRead?.label }}</h2>
            <div class="mt-3">
              <component
                :is="personalScope ? 'button' : NuxtLink"
                v-if="showAgreementRow"
                :to="personalScope ? undefined : { path: `${editorPath}/agreement`, query: route.query }"
                type="button"
                :class="rowClass"
                data-testid="booking-agreement-row"
                @click="personalScope && (guestAgreementOpen = true)"
              >
                <UIcon name="i-lucide-file-text" class="size-4 shrink-0 text-highlighted" />
                <span class="min-w-0 flex-1">
                  <span class="block font-medium" data-testid="booking-agreement-status">{{ agreementRowSummary ?? agreementLabelText }}</span>
                </span>
                <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </component>
            </div>
            <component
              :is="personalScope ? 'div' : NuxtLink"
              v-if="showDepositRow && depositRead"
              :to="personalScope ? undefined : { path: `${editorPath}/deposit`, query: route.query }"
              :class="rowClass"
              data-testid="booking-deposit-row"
            >
              <UIcon name="i-lucide-shield-check" class="size-4 shrink-0 text-highlighted" />
              <span class="min-w-0 flex-1">
                <span class="block font-medium">{{ depositRead.label }}</span>
                <span class="block text-xs text-muted" data-testid="booking-deposit-status">{{ depositSummary }}</span>
              </span>
              <UIcon v-if="!personalScope" name="i-lucide-chevron-right" class="size-4 text-muted" />
            </component>
            <DashboardListItemDialog v-if="personalScope && guestAgreementOpen && conversationId && agreementRead" v-model:open="guestAgreementOpen" :title="agreementLabelText ?? ''" :show-actions="false">
              <BookingAgreement
                :conversation-id="conversationId"
                :preloaded="{ agreement: agreementRead.agreement, canManage: false }"
                @open-signing="(value) => {
                  guestAgreementOpen = false
                  signingAgreement = value
                  signingOpen = true
                }"
              />
            </DashboardListItemDialog>
            <AgreementSignSheet
              v-if="signingAgreement && conversationId"
              v-model:open="signingOpen"
              :conversation-id="conversationId"
              :agreement="signingAgreement"
              @signed="refreshDetails()"
            />
          </div>
          <div v-if="panel.location || panel.address || panel.pin || panel.guide?.directions" id="getting-there" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.getting_there') }}</h2>
            <StaySetupMap v-if="panel.pin" :key="`${panel.pin.latitude},${panel.pin.longitude}`" :pin="panel.pin" :marker-icon="stay ? 'i-lucide-house' : 'i-lucide-map-pin'" :interactive="false" compact class="mt-4" />
            <p v-if="panel.location" class="mt-4 text-sm font-medium text-highlighted">{{ panel.location }}</p>
            <p v-if="panel.address" :class="panel.location ? 'mt-1' : 'mt-4'" class="text-sm text-muted">{{ panel.address }}</p>
            <template v-if="panel.guide?.directions">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.directions_from_your_host') }}</h3>
              <p ref="directionsPreview" class="mt-1 line-clamp-6 whitespace-pre-wrap text-sm text-muted">{{ panel.guide.directions }}</p>
              <button v-if="directionsClipped" type="button" class="mt-1 text-sm font-medium text-highlighted underline" @click="guideSection = 'directions'">{{ $t('cms.read_more') }}</button>
            </template>
            <div v-if="panel.address || panel.mapsUrl" class="mt-3">
              <button v-if="panel.address" type="button" :class="rowClass" @click="copyAddress(panel.address)">
                <UIcon name="i-lucide-copy" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.copy_address') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </button>
              <a v-if="panel.mapsUrl" :href="panel.mapsUrl" target="_blank" rel="noopener noreferrer" :class="rowClass">
                <UIcon name="i-lucide-map-pin" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.get_directions') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </a>
            </div>
          </div>

          <div v-if="panel.guide && (panel.guide.method || panel.guide.instructions || panel.guide.wifi)" id="checking-in" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.checking_in') }}</h2>
            <template v-if="panel.guide.method">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.check_in_method') }}</h3>
              <p class="mt-1 text-sm text-muted">{{ panel.guide.method }}</p>
            </template>
            <button v-if="panel.guide.instructions || panel.guide.wifi" type="button" :class="rowClass" class="mt-3" @click="guideSection = 'check-in'">
              <UIcon name="i-lucide-key-round" class="size-4 shrink-0" /><span class="min-w-0 flex-1">{{ $t('cms.how_to_get_inside') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
            </button>
          </div>

          <div v-if="panel.guide && (panel.guide.manual || panel.guide.rules.length || panel.guide.safety.length || panel.listingUrl)" id="rules-and-instructions" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.rules_and_instructions') }}</h2>
            <template v-if="panel.guide.manual">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.house_manual') }}</h3>
              <p ref="manualPreview" class="mt-1 line-clamp-3 whitespace-pre-wrap text-sm text-muted">{{ panel.guide.manual }}</p>
              <button v-if="manualClipped" type="button" class="mt-1 text-sm font-medium text-highlighted underline" @click="guideSection = 'manual'">{{ $t('cms.show_more') }}</button>
            </template>
            <template v-if="panel.guide.rules.length">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.house_rules') }}</h3>
              <p ref="rulesPreview" class="mt-1 line-clamp-3 whitespace-pre-line text-sm text-muted">{{ panel.guide.rules.join('\n') }}</p>
              <button v-if="rulesClipped" type="button" class="mt-1 text-sm font-medium text-highlighted underline" @click="guideSection = 'rules'">{{ $t('cms.show_more') }}</button>
            </template>
            <template v-if="panel.guide.safety.length">
              <h3 class="mt-5 text-sm font-semibold text-highlighted">{{ $t('cms.safety_and_property') }}</h3>
              <ul class="mt-1 space-y-1 text-sm text-muted"><li v-for="line in panel.guide.safety" :key="line">{{ line }}</li></ul>
            </template>
            <a v-if="panel.listingUrl" :href="panel.listingUrl" target="_blank" rel="noopener noreferrer" :class="rowClass" class="mt-3">
              <UIcon name="i-lucide-store" class="size-4 shrink-0" /><span class="min-w-0 flex-1">{{ $t('cms.show_listing') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
            </a>
          </div>

          <div v-if="panel.host || panel.coHosts.length || (personalScope && panel.contact.length)" :class="sectionClass">
            <div v-if="panel.host" class="flex items-center gap-4">
              <h2 class="min-w-0 flex-1 text-lg font-semibold text-highlighted">{{ $t('cms.hosted_by_value_1', { value_1: panel.host.name }) }}</h2>
              <UAvatar :src="panel.host.photo_url ?? undefined" :alt="panel.host.name" size="xl" class="bg-accented" />
            </div>
            <div v-if="panel.host?.bio" class="mt-4">
              <h3 class="text-sm font-semibold text-highlighted">{{ $t('cms.about_your_host') }}</h3>
              <p ref="hostPreview" class="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted">{{ panel.host.bio }}</p>
              <button v-if="hostClipped" type="button" class="mt-1 text-sm font-medium text-highlighted underline" @click="showProfile(t('cms.about_your_host'), panel.host?.bio)">{{ $t('cms.show_more') }}</button>
            </div>
            <div v-for="(coHost, index) in panel.coHosts" :key="index" class="mt-5 flex items-center gap-4">
              <div class="min-w-0 flex-1">
                <h3 class="text-sm font-semibold text-highlighted">{{ $t('cms.co_host') }}</h3>
                <button v-if="coHost.bio" type="button" class="mt-1 text-sm text-highlighted underline" @click="showProfile(coHost.name, coHost.bio)">{{ coHost.name }}</button>
                <p v-else class="mt-1 text-sm text-muted">{{ coHost.name }}</p>
              </div>
              <UAvatar :src="coHost.photo_url ?? undefined" :alt="coHost.name" size="xl" class="bg-accented" />
            </div>
            <div v-if="personalScope && panel.contact.length" class="mt-3">
              <NuxtLink v-for="action in panel.contact" :key="action.label" :to="action.to" :class="rowClass" :data-testid="action.testid">
                <UIcon :name="action.icon" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ action.label }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </NuxtLink>
            </div>
          </div>

          <!-- A purchase that is an order shows the order itself: its lines, where it goes and whether it has gone. -->
          <div v-if="purchase && !personalScope && booking?.membership_id" :class="sectionClass">
            <MembershipPanel :membership-id="booking.membership_id" :manage="canManageMembership" />
          </div>
          <div v-else-if="purchase && !personalScope && conversationId" :class="sectionClass">
            <OrderPanel :conversation-id="conversationId" payment-page />
          </div>
          <div v-if="detail || (booking?.type === 'booking' && booking.payments !== null) || booking?.payments?.length" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.payment_info') }}</h2>
            <template v-if="detail">
              <!-- Airbnb's payment rows: the label on the left, the amount on the right, both in the body colour. A channel's guest pays the channel, so its total is the booking's. -->
              <template v-if="channelManaged">
                <p class="mt-5 flex items-baseline justify-between gap-4 text-base font-semibold text-highlighted">
                  <span>{{ $t('cms.total') }}</span>
                  <span data-testid="stay-amount-paid">{{ money(detail.total_minor) }}</span>
                </p>
                <p class="mt-1 text-sm text-muted">{{ $t('cms.payments_changes_and_cancellations_are_managed_on_value_1', { value_1: channelName }) }}</p>
              </template>
              <!-- Hostaway's booking money: total, paid and balance, with where it stands. -->
              <template v-else>
                <p v-if="detail.monthly_rate_minor !== null" class="mt-5 flex items-baseline justify-between gap-4 text-base text-highlighted" data-testid="stay-monthly-rate">
                  <span>{{ $t('cms.monthly_rate') }}</span><span>{{ money(detail.monthly_rate_minor) }}</span>
                </p>
                <!-- The total leads to where it is changed, with the dates and guests it is priced on. -->
                <component :is="priceEditable ? NuxtLink : 'p'" :to="priceEditable ? { path: `${editorPath}/dates`, query: route.query } : undefined"
                  class="mt-5 flex items-center justify-between gap-4 text-base text-highlighted" data-testid="stay-total">
                  <span>{{ $t('cms.total') }}</span>
                  <span class="flex items-center gap-2">
                    <UBadge v-if="detail.payment_status" :color="PAYMENT_STATUS_COLORS[detail.payment_status]" variant="subtle" size="sm" :label="PAYMENT_STATUS_LABELS[detail.payment_status]" data-testid="stay-payment-status" />
                    <span>{{ money(detail.total_minor) }}</span>
                    <UIcon v-if="priceEditable" name="i-lucide-chevron-right" class="size-4 text-muted" />
                  </span>
                </component>
                <p class="mt-2 flex items-baseline justify-between gap-4 text-base text-highlighted">
                  <span>{{ $t('cms.paid') }}</span>
                  <span data-testid="stay-amount-paid">{{ money(detail.paid_minor) }}</span>
                </p>
                <p v-if="detail.refunded_minor > 0" class="mt-2 flex items-baseline justify-between gap-4 text-base text-highlighted">
                  <span>{{ $t('cms.refunded') }}</span><span data-testid="stay-amount-refunded">{{ money(detail.refunded_minor) }}</span>
                </p>
                <p class="mt-2 flex items-baseline justify-between gap-4 text-base font-semibold text-highlighted">
                  <span>{{ $t('cms.balance') }}</span>
                  <span data-testid="stay-balance">{{ money(detail.balance_minor) }}</span>
                </p>
              </template>
              <!-- A stay paid monthly: each month, what it is due and where it stands. -->
              <ul v-if="detail.installments" class="mt-4 divide-y divide-default border-y border-default" data-testid="stay-monthly-ledger">
                <li v-for="period in detail.installments" :key="period.period_start" class="flex items-start justify-between gap-4 py-3 text-sm">
                  <span class="min-w-0">
                    <span class="block text-highlighted">{{ reservationDay(period.period_start) }} – {{ reservationDay(previousDay(period.period_end)) }}</span>
                    <span class="block text-xs text-muted">{{ $t('cms.due_value_1', { value_1: reservationDay(period.period_start) }) }}</span>
                  </span>
                  <span class="shrink-0 text-right">
                    <span class="block text-highlighted">{{ period.status === 'partial' ? $t('cms.value_1_of_value_2', { value_1: money(period.paid_minor), value_2: money(period.amount_minor) }) : money(period.amount_minor) }}</span>
                    <UBadge :color="LEDGER_COLORS[period.status]" variant="subtle" size="sm" :label="LEDGER_LABELS[period.status]" />
                  </span>
                </li>
              </ul>
              <template v-if="!personalScope">
                <ul v-if="!channelManaged && detail.payments.length" class="mt-4 space-y-3">
                  <li v-for="payment in detail.payments" :key="payment.id" class="flex items-center gap-4">
                    <span class="min-w-0 flex-1">
                      <span class="block text-sm text-highlighted">{{ money(payment.amount_minor) }} · {{ methodLabel(payment.method) }}</span>
                      <span class="block text-xs text-muted">{{ formatCalendarDate(payment.paid_on, registryLocale) }}{{ payment.reference ? ` · ${payment.reference}` : '' }}</span>
                    </span>
                    <UButton v-if="manage" icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="$t('cms.delete_payment_of_value_1', { value_1: money(payment.amount_minor) })" :loading="busy === payment.id" @click="deletePayment(payment.id)" />
                  </li>
                </ul>
                <!-- Each Stripe payment: the checkout, then each month of a stay paid monthly. -->
                <div v-for="online in detail.online_payments" :key="online.payment_id" class="mt-2" data-testid="stay-online-payment">
                  <NuxtLink :to="paymentPath(online.payment_id)" :class="rowClass">
                    <UIcon name="i-lucide-receipt-text" class="size-4 shrink-0 text-highlighted" />
                    <span class="min-w-0 flex-1"><i18n-t keypath="cms.value_1_paid_online_content_1" scope="global"><template #value_1>{{ money(online.captured_minor - online.refunded_minor) }}</template><template #content_1><span class="block text-xs text-muted">{{ formatCreatedAt(online.created_at) }}</span></template></i18n-t></span>
                    <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                  </NuxtLink>
                  <NuxtLink v-if="manage && online.captured_minor > online.refunded_minor" :to="{ path: `${paymentPath(online.payment_id)}/refund`, query: { payment: online.payment_id } }" :class="rowClass">
                    <UIcon name="i-lucide-undo-2" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.send_a_refund') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                  </NuxtLink>
                </div>
                <NuxtLink v-if="manage && !channelManaged && !requestStatus" :to="{ path: `${editorPath}/payment`, query: route.query }" :class="rowClass" class="mt-2" data-testid="stay-record-payment">
                  <UIcon name="i-lucide-receipt-text" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.record_a_payment') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                </NuxtLink>
              </template>
              <template v-else>
                <a v-for="online in detail.online_payments.filter(entry => entry.receipt_url)" :key="online.payment_id" :href="online.receipt_url!" target="_blank" rel="noopener noreferrer" :class="rowClass" class="mt-2">
                  <UIcon name="i-lucide-receipt-text" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.receipt_value_1', { value_1: formatCreatedAt(online.created_at) }) }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                </a>
              </template>
            </template>
            <DashboardEmptyState v-else-if="booking?.payments?.length === 0" illustration="/images/empty-states/payments.webp" :title="$t('cms.no_payments_recorded')" />
            <PaymentDetails v-for="entry in booking?.payments" :key="entry.payment.id" :payment="entry.payment" :refunds="entry.refunds">
              <template v-if="!personalScope && entry.payment.captured_amount > entry.payment.refunded_amount" #actions>
                <NuxtLink :to="{ path: `${editorPath}/refund`, query: { ...route.query, payment: entry.payment.id } }" :class="rowClass">
                  <UIcon name="i-lucide-undo-2" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.send_a_refund') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
                </NuxtLink>
              </template>
            </PaymentDetails>
            <!-- A session booked with a deposit: its whole price, what was paid and what is left to pay at the session (#2179). -->
            <template v-if="booking?.type === 'booking' && booking.balance">
              <p class="mt-5 flex items-baseline justify-between gap-4 text-base text-highlighted">
                <span>{{ $t('cms.total') }}</span><span data-testid="booking-total">{{ balanceMoney(booking.balance.total_minor) }}</span>
              </p>
              <p class="mt-2 flex items-baseline justify-between gap-4 text-base text-highlighted">
                <span>{{ $t('cms.paid') }}</span><span data-testid="booking-amount-paid">{{ balanceMoney(booking.balance.paid_minor) }}</span>
              </p>
              <p class="mt-2 flex items-baseline justify-between gap-4 text-base font-semibold text-highlighted">
                <span>{{ personalScope ? $t('cms.due_at_the_start') : $t('cms.balance') }}</span><span data-testid="booking-balance">{{ balanceMoney(booking.balance.owed_minor) }}</span>
              </p>
              <ul v-if="booking.balance.payments.length" class="mt-4 space-y-3">
                <li v-for="receipt in booking.balance.payments" :key="receipt.id" class="flex items-center gap-4">
                  <span class="min-w-0 flex-1">
                    <span class="block text-sm text-highlighted">{{ balanceMoney(receipt.amount_minor) }} · {{ methodLabel(receipt.method) }}</span>
                    <span class="block text-xs text-muted">{{ formatCalendarDate(receipt.paid_on, registryLocale) }}{{ receipt.reference ? ` · ${receipt.reference}` : '' }}</span>
                  </span>
                  <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="$t('cms.delete_payment_of_value_1', { value_1: balanceMoney(receipt.amount_minor) })" :loading="busy === receipt.id" @click="deleteSessionPayment(receipt.id)" />
                </li>
              </ul>
              <NuxtLink v-if="!personalScope && booking.status === 'confirmed'" :to="{ path: `${editorPath}/payment`, query: route.query }" :class="rowClass" class="mt-2" data-testid="booking-record-payment">
                <UIcon name="i-lucide-receipt-text" class="size-4 shrink-0 text-highlighted" /><span class="min-w-0 flex-1">{{ $t('cms.record_a_payment') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
              </NuxtLink>
            </template>
          </div>
          <div v-if="!purchase" id="reservation-support" :class="sectionClass">
            <h2 class="text-lg font-semibold text-highlighted">{{ $t('cms.get_support_anytime') }}</h2>
            <NuxtLink to="/help" :class="rowClass" class="mt-3">
              <UIcon name="i-lucide-circle-help" class="size-4 shrink-0" /><span class="min-w-0 flex-1">{{ $t('cms.visit_the_help_center') }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
            </NuxtLink>
          </div>
        </section>
      </template>
    </div>
  </DashboardIndexPanel>

  <ReservationItinerary
    v-if="itinerary && panel?.code"
    v-model:open="itineraryOpen"
    :itinerary="itinerary"
    :confirmation-code="panel.code"
  />

  <DashboardListItemDialog v-if="panel?.guide" v-model:open="guideOpen" :title="guideSection ? guideLabels[guideSection] : ''" :show-actions="false">
    <p v-if="guideSection === 'directions'" class="whitespace-pre-wrap text-sm text-muted">{{ panel.guide.directions }}</p>
    <p v-else-if="guideSection === 'manual'" class="whitespace-pre-wrap text-sm text-muted">{{ panel.guide.manual }}</p>
    <ul v-else-if="guideSection === 'rules'" class="space-y-2 text-sm text-muted">
      <li v-for="rule in panel.guide.rules" :key="rule">{{ rule }}</li>
    </ul>
    <div v-else-if="guideSection === 'check-in'" class="space-y-4 text-sm">
      <p v-if="panel.guide.instructions" class="whitespace-pre-wrap text-muted">{{ panel.guide.instructions }}</p>
      <div v-if="panel.guide.wifi">
        <h3 class="mb-1 font-semibold">{{ $t('cms.wi_fi') }}</h3>
        <p v-if="panel.guide.wifi.network" class="text-muted">{{ panel.guide.wifi.network }}</p>
        <p v-if="panel.guide.wifi.password" class="text-muted">{{ panel.guide.wifi.password }}</p>
      </div>
    </div>
    <template v-else-if="guideSection === 'checkout'">
      <ul class="space-y-3">
        <li v-for="instruction in panel.guide.checkout" :key="instruction.task" class="flex gap-4">
          <UIcon :name="stayCheckoutTasks(registryLocale)[instruction.task].icon" class="mt-0.5 size-4 shrink-0 text-highlighted" />
          <span><span class="block text-sm text-highlighted">{{ stayCheckoutTasks(registryLocale)[instruction.task].label }}</span><span v-if="instruction.details" class="block whitespace-pre-wrap text-xs text-muted">{{ instruction.details }}</span></span>
        </li>
      </ul>
      <UButton v-if="panel.guide.checkoutEditor" :to="panel.guide.checkoutEditor" :label="$t('cms.edit')" color="neutral" variant="outline" class="mt-5" />
    </template>
  </DashboardListItemDialog>

  <DashboardListItemDialog v-model:open="profileOpen" :title="profile?.title ?? ''" :show-actions="false">
    <p class="whitespace-pre-wrap break-words text-sm text-muted">{{ profile?.bio }}</p>
  </DashboardListItemDialog>

  <DashboardListItemDialog v-model:open="policyOpen" :title="booking?.policy?.heading || $t('cms.cancellation_policy')" :show-actions="false">
    <ul v-if="policy" class="space-y-3 text-sm text-muted">
      <li v-for="term in policy.terms" :key="term">{{ term }}</li>
    </ul>
    <ul v-else-if="booking?.policy" class="space-y-3">
      <li v-for="item in booking.policy.items" :key="item.id" class="flex gap-3">
        <UIcon name="i-lucide-check" class="mt-0.5 size-4 shrink-0 text-success" />
        <p class="text-sm text-muted">{{ item.text }}</p>
      </li>
    </ul>
  </DashboardListItemDialog>
  <!--
    Cancelling gets a screen that states the consequence and lets the tenant say
    why, rather than a native confirm() stacked on top of the sheet that opened
    it. The note travels with the notification the guest receives.
  -->
  <DashboardListItemDialog
    v-model:open="cancelOpen"
    :title="$t('cms.cancel_value_1', { value_1: noun })"
    :show-actions="false"
    :error="actionError"
  >
    <div v-if="booking" class="space-y-5">
      <p class="text-sm leading-relaxed text-muted">{{ cancellationSummary }}</p>
      <UFormField v-if="!personalScope" :label="$t('cms.add_a_note_for_value_1', { value_1: firstName(booking.guest_name ?? '') })" :hint="$t('cms.optional')">
        <UTextarea v-model="cancelNote" :rows="4" maxlength="500" class="w-full" :placeholder="$t('cms.let_them_know_why_and_what_happens_next')" />
      </UFormField>
      <p v-if="personalScope" class="text-sm text-muted">
        {{ $t('cms.value_1_is_told_the_value_2_was_cancelled', { value_1: booking.organization_name, value_2: noun }) }} <template v-if="refundable && booking.guest_cancel_refunds">{{ $t('cms.your_payment_is_refunded_in_full') }}</template>
        <template v-else-if="refundable">{{ $t('cms.free_cancellation_has_closed_so_your_payment_won_t_be_refunded') }}</template> {{ $t('cms.this_cannot_be_undone') }} </p>
      <p v-else class="text-sm text-muted">
        {{ $t('cms.value_1_is_told_the_value_2_was_cancelled_value_3', { value_1: firstName(booking.guest_name ?? ''), value_2: noun, value_3: cancelNote.trim() ? $t('cms.with_your_note') : '' }) }} <template v-if="refundable">{{ $t('cms.their_value_1_payment_is_refunded_in_full_you_approve_that_next', { value_1: paymentMoney(refundable, booking.payments![0]!.payment.currency, registryLocale) }) }}</template> {{ $t('cms.this_cannot_be_undone') }} </p>
      <div class="flex items-center justify-between gap-4 pt-1">
        <UButton :label="$t('cms.keep_value_1', { value_1: noun })" color="neutral" variant="ghost" @click="cancelOpen = false" />
        <UButton :label="$t('cms.cancel_value_1', { value_1: noun })" color="error" :loading="busy === 'cancel'" @click="runAction('cancel')" />
      </div>
    </div>
  </DashboardListItemDialog>
</template>

<script lang="ts">
import type { ComputedRef, InjectionKey, Ref } from 'vue'
import type { DashboardBookingDetails, DashboardRecordType } from '~/server/utils/dashboard-booking-details'

/** The record its levels edit; the change request keeps its own draft. */
/** A change to a stay: its dates and party, and the one amount it is priced by. */
type StayChangeInput = { version: number; check_in_date: string; check_out_date: string; adults: number; children: number; overbooking?: true } & ({ total_minor: number } | { monthly_rate_minor: number })
export interface BookingEditor {
  bookingType: DashboardRecordType
  refresh: () => Promise<void>
  booking: Ref<DashboardBookingDetails | null>
  noun: ComputedRef<string>
  messageTo: ComputedRef<string | null>
  callTo: ComputedRef<string | null>
  firstName: (name: string) => string
  formatCreatedAt: (value: string) => string
  /** The team's private note on this booking or stay, when the viewer can edit it. */
  note: ComputedRef<{ id: string; version: number; text: string } | null>
  savePrivateNote: (input: { id: string; version: number; text: string }) => Promise<void>
  /** A stay's offline payment step: its currency, today at the home, and the write. */
  stayPayment: { currency: ComputedRef<string | null>; today: () => string; months: ComputedRef<import('~/server/domain/stays').StayLedgerPeriod[] | null>; record: (input: { amount: string; method: StayPaymentMethod; paid_on: string; reference: string; period_start: string; idempotency_key: string }) => Promise<void> }
  /**
   * The booking's agreement as the business manages it: the current document,
   * who it may ask to sign, and what the booking is. Null when the booking's
   * read carries no agreement for this viewer to manage.
   */
  agreement: ComputedRef<{
    conversationId: string
    label: string
    title: string
    when: { label: string; value: string; detail: string | null }[]
    current: import('~/shared/agreements').BookingAgreement | null
    signers: { key: string; name: string; role: 'guest' | 'host' }[]
    /** The listing has the business's own template to fill from this booking. */
    template: boolean
  } | null>
  /** The booking's refundable deposit for the business's Deposit leaf; null where the booking has no currency or the viewer is the guest. */
  deposit: ComputedRef<{ bookingId: string; current: import('~/shared/deposits').BookingDeposit; today: string } | null>
  /** A stay's Change reservation step: what it is now, and the write. */
  stayChange: { stay: ComputedRef<{ version: number; check_in_date: string; check_out_date: string; adults: number; children: number; total_minor: number; monthly_rate_minor: number | null } | null>; currency: ComputedRef<string | null>; save: (input: StayChangeInput) => Promise<ReturnType<typeof savedStayExtension>> }
  /** A stay the business recorded: its guest as the Guest leaf edits them. Null for any other record. */
  stayGuest: { guest: ComputedRef<{ version: number; name: string; email: string | null; phone: string | null } | null>; save: (input: { version: number; guest_name: string; guest_email: string | null; guest_phone: string | null }) => Promise<void> }
}

export const bookingEditorKey = Symbol('booking-editor') as InjectionKey<BookingEditor>
</script>

<script setup lang="ts">
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { RouteLocationRaw } from 'vue-router'
import { useResizeObserver } from '@vueuse/core'
import { manageReservationGuestsKey } from '~/lib/components/workspace/messages/guest-thread-client'
import { STAY_PRESENTATION } from '~/utils/product-presentation'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import FormAnswersCard from '~/components/forms/FormAnswersCard.vue'
import PaymentDetails from '~/components/dashboard/PaymentDetails.vue'
import OrderPanel from '~/components/dashboard/OrderPanel.vue'
import MembershipPanel from '~/components/dashboard/MembershipPanel.vue'
import ReservationItinerary, { type ReservationItineraryDetails } from '~/components/dashboard/ReservationItinerary.vue'
import ChannelMark from '~/lib/components/workspace/messages/ChannelMark.vue'
import { paymentMoney } from '~/shared/payment-display'
import { authClient } from '~/lib/auth-client'
import { NuxtLink } from '#components'
import { formatCalendarDate, formatTime, formatTimestamp, isValidCalendarDate, localDateAt } from '~/utils/timezone'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import DashboardIndexPanel from '~/lib/components/workspace/dashboard/DashboardIndexPanel.vue'
import { getErrorMessage } from '~/utils/errors'
import { getVerticalCopy, normalizeVertical } from '~/utils/vertical-copy'
import { stayCheckInMethods, stayCheckoutTasks } from '~/shared/stay-listing'
import DashboardConfirmDialog from '~/components/dashboard/DashboardConfirmDialog.vue'
import { isChannelManagedStay, STAY_CHANNEL_LABELS, stayPaymentMethodLabels, type StayPaymentMethod } from '~/shared/bookings'
import { isTurnoverReadiness } from '~/shared/turnover-checklist'
import { bookedPolicyTerms } from '~/shared/stay-cancellation'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, majorAmountToMinor } from '~/shared/prices'
import { formatPostalAddress } from '~/utils/postal-address'
import StaySetupMap from './StaySetupMap.client.vue'
import BookingAgreement from '~/components/booking/BookingAgreement.vue'
import AgreementSignSheet from '~/components/booking/AgreementSignSheet.vue'
import { agreementLabel, agreementStatusLine, type BookingAgreement as BookingAgreementRecord } from '~/shared/agreements'
import { depositLabel, depositStatusLine } from '~/shared/deposits'
import { ApiClientError } from '~/utils/api-clients'
const { locale: registryLocale } = useI18n()


const props = defineProps<{
  bookingType: DashboardRecordType
  bookingId: string
  /** The record's canonical URL, which the rows that change it link into. */
  editorPath: string
  /** The account that booked, reading its own record: no team controls, its own cancel. */
  personalScope?: boolean
}>()
const recordLevel = useRouteLevel()
const route = useRoute()
const closeTo = computed(() => {
  const { from, q } = route.query
  if (!props.personalScope && /^\/dashboard\/[^/]+\/bookings\/[^/]+\/?$/.test(route.path)
    && typeof from === 'string' && isValidCalendarDate(from)) {
    return { path: `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/calendar`, query: { from, q } }
  }
  return recordLevel.to.value
})
const runtimeConfig = useRuntimeConfig()
const guestManagement = inject(manageReservationGuestsKey)
const photoArrow = { color: 'neutral', variant: 'solid', size: 'sm', class: 'bg-white text-black hover:bg-white/90 disabled:opacity-0' } as const
const guideLabels = {
  get directions() { return t('cms.directions_from_your_host') },
  get 'check-in'() { return t('cms.how_to_get_inside') },
  get manual() { return t('stay.house_manual') },
  get rules() { return t('stay.house_rules') },
  get checkout() { return t('cms.checkout_details') },
}
const guideSection = ref<keyof typeof guideLabels | null>(null)
const guideOpen = computed({
  get: () => guideSection.value !== null,
  set: open => { if (!open) guideSection.value = null },
})

function textPreview() {
  const element = ref<HTMLElement | null>(null)
  const clipped = ref(false)
  useResizeObserver(element, () => {
    const preview = element.value
    clipped.value = preview !== null && preview.scrollHeight > preview.clientHeight
  })
  return { element, clipped }
}
const { element: directionsPreview, clipped: directionsClipped } = textPreview()
const { element: manualPreview, clipped: manualClipped } = textPreview()
const { element: rulesPreview, clipped: rulesClipped } = textPreview()
const { element: hostPreview, clipped: hostClipped } = textPreview()
const profile = ref<{ title: string; bio: string } | null>(null)
const profileOpen = computed({
  get: () => profile.value !== null,
  set: open => { if (!open) profile.value = null },
})
function showProfile(title: string, bio: string | null | undefined) {
  if (bio) profile.value = { title, bio }
}

interface PanelLink {
  label: string
  icon: string
  to: RouteLocationRaw
  testid?: string
}

type PanelShortcut = {
  label: string
  icon: string
  detail: string | null | undefined
  href?: string
  to?: string
  run?: () => void
}

type PanelAction = PanelLink | {
  label: string
  icon: string
  to?: undefined
  run: () => void
  testid?: string
}

const sectionClass = 'mt-8 border-t border-default pt-7'
const rowClass = 'flex w-full items-center gap-3 py-2.5 text-left text-sm text-highlighted disabled:opacity-50'

const dashboardApi = props.personalScope ? applicationFetch : useDashboardApi()
const actionError = ref<string | null>(null)
const editorPath = computed(() => props.editorPath)
const { data, booking, error, presentation, noun, pageTitle: timedTitle, orgSlug, purchase, refresh: refreshDetails, clear } = await useBookingDetails(props.bookingType, props.bookingId, props.personalScope)
const realtime = useDashboardInvalidations()
watchEffect(() => {
  if (error.value && !data.value) showError(error.value)
})

const formattedTime = computed(() => {
  if (!booking.value?.booking_time) return ''
  const start = formatTime(booking.value.booking_time, registryLocale.value)
  const { booking_date: bookingDate, booking_end_date: bookingEndDate, booking_end_time: bookingEndTime } = booking.value
  if (!bookingEndTime) return start
  // A visit past midnight says which day it ends.
  const endDay = bookingEndDate && bookingEndDate !== bookingDate
    ? `${formatCalendarDate(bookingEndDate, registryLocale.value, { month: 'short', day: 'numeric', ...(bookingEndDate.slice(0, 4) !== bookingDate.slice(0, 4) ? { year: 'numeric' } : {}) })}, `
    : ''
  return `${start} – ${endDay}${formatTime(bookingEndTime, registryLocale.value)}`
})
const recordGuestName = computed(() => booking.value?.guest_name ?? stay.value?.guest_name ?? null)
const recordGuestImage = computed(() => booking.value?.guest_image_url ?? detail.value?.guest_image_url ?? null)
const partySize = computed(() => booking.value?.party_size ?? guestCount.value)
const recordCopy = computed(() => booking.value ? getVerticalCopy(booking.value.vertical, registryLocale.value) : null)
const bookingParty = computed(() => booking.value && normalizeVertical(booking.value.vertical) === 'service' ? 'clients' : 'guests')
const manageGuestsLabel = computed(() => t('cms.manage_value_1', { value_1: recordCopy.value?.guestsLabelPlural ?? t('cms.guests_21d1f8') }))
function manageBookingParty() { guestManagement?.open(bookingParty.value) }
const otherGuestLabel = computed(() => t('cms.value_1_other_value_2', { value_1: partySize.value - 1, value_2: partySize.value === 2 ? recordCopy.value?.guestLabel ?? t('cms.guest_84983c') : recordCopy.value?.guestsLabelPlural ?? t('cms.guests_21d1f8') }))
const cancellationSummary = computed(() => booking.value?.policy?.items.find(item => item.id === 'cancellation')?.text)
const conversationId = computed(() => booking.value?.conversation_id ?? detail.value?.conversation_id ?? null)
/** The agreement the booking's own read carries, and for the business who it may ask to sign; a read that carries none (a turnover) shows none. */
const agreementRead = computed(() => {
  const record = booking.value ?? detail.value
  if (!record || !('agreement' in record) || record.agreement === undefined) return null
  return {
    agreement: record.agreement,
    signers: 'agreement_signers' in record ? record.agreement_signers ?? null : null,
    template: 'agreement_template' in record && record.agreement_template === true,
  }
})
const signingAgreement = ref<BookingAgreementRecord | null>(null)
/** The deposit the booking's read carries: null for a booking with no price, absent where the read carries none. */
const depositRead = computed(() => {
  const record = booking.value ?? detail.value
  const deposit = record && 'deposit' in record ? record.deposit ?? null : null
  if (!deposit) return null
  const kind = booking.value?.product_kind ?? (stay.value ? 'stay' : null)
  if (!kind) throw new Error('A deposit has no booked product')
  return { ...deposit, label: depositLabel(kind, registryLocale.value) }
})
// With nothing sent yet the row opens the send checklist, so it shows only to someone who may send: the read names their signers.
const showAgreementRow = computed(() => Boolean(conversationId.value && agreementRead.value && (agreementRead.value.agreement || (!props.personalScope && agreementRead.value.signers))))
// A guest sees the deposit once the business asks for one; the business always sees where to set it.
const showDepositRow = computed(() => Boolean(depositRead.value && (!props.personalScope || depositRead.value.required_minor !== null || depositRead.value.entries.length)))
const depositSummary = computed(() => {
  const value = depositRead.value
  if (!value) return null
  const currency = value.currency
  if (!isCurrencyCode(currency)) throw new Error(t('cms.unsupported_deposit_currency_value_1', { value_1: currency }))
  return depositStatusLine(value, minor => formatMinorAmount(minor, currency, registryLocale.value), registryLocale.value)
})
const guestAgreementOpen = ref(false)
const signingOpen = ref(false)
/** The business's word for the document: the agreement's own, or the booking's kind's before one exists. */
const agreementLabelText = computed(() => {
  if (!agreementRead.value) return null
  if (agreementRead.value.agreement) return agreementRead.value.agreement.label
  return agreementLabel(stay.value ? 'stay' : booking.value?.product_kind ?? 'stay', false, registryLocale.value)
})
const agreementRowSummary = computed(() => {
  const value = agreementRead.value?.agreement
  if (!value) return props.personalScope ? null : t('cms.not_sent')
  return agreementStatusLine(value, registryLocale.value)
})

const messageTo = computed(() => {
  if (!conversationId.value || (stay.value && !props.personalScope && !managedStay.value?.can_message_guest)) return null
  return `/dashboard/${encodeURIComponent(orgSlug.value)}/messages/${encodeURIComponent(conversationId.value)}`
})
const canChangeBooking = computed(() => Boolean(booking.value && !booking.value.complete && ['pending', 'confirmed'].includes(booking.value.status)))
const callTo = computed(() => {
  const phone = booking.value?.guest_phone ?? (!props.personalScope ? detail.value?.guest_phone : null)
  return phone ? `tel:${phone}` : null
})
const contactCallTo = computed(() => {
  if (!props.personalScope) return callTo.value
  const phone = recordHome.value?.contact_phone ?? booking.value?.contact_phone
  return phone ? `tel:${phone}` : null
})
const guestDetailLink = computed(() => (booking.value?.type === 'booking' || stayGuest.value) && !props.personalScope ? { path: `${editorPath.value}/guest`, query: route.query } : undefined)

const policyOpen = ref(false)
const toast = useToast()

async function copyAddress(address: string) {
  try {
    await navigator.clipboard.writeText(address)
    toast.add({ get title() { return t('cms.address_copied') }, color: 'success' })
  } catch (cause) {
    toast.add({ get title() { return t('cms.address_could_not_be_copied') }, description: getErrorMessage(cause, t('cms.clipboard_unavailable')), color: 'error' })
  }
}
const { t } = useI18n()
const session = authClient.useSession()
// The buyer's answer to a change, on the record itself; the email link records the same decision.
const answering = ref<'accept' | 'decline' | null>(null)
const changeResult = ref<string | null>(null)
async function answerChange(decision: 'accept' | 'decline') {
  const change = booking.value?.pending_change
  if (!change || !booking.value?.conversation_id || answering.value) return
  answering.value = decision
  actionError.value = null
  changeResult.value = null
  try {
    await applicationFetch(`/api/public/booking-changes/${encodeURIComponent(booking.value.conversation_id)}/${encodeURIComponent(change.message_id)}`, {
      method: 'POST',
      body: { decision },
      validate: (value): value is { status: 'accepted' | 'declined' } => isRecord(value) && value.status === (decision === 'accept' ? 'accepted' : 'declined'),
    })
    await refreshDetails()
    if (error.value) throw error.value
    changeResult.value = decision === 'accept' ? t('booking.change_accepted') : t('booking.change_declined')
  } catch (cause) {
    actionError.value = getErrorMessage(cause, t('cms.your_answer_could_not_be_saved'))
    if (!error.value) await refreshDetails()
  } finally {
    answering.value = null
  }
}
const cancelOpen = ref(false)
const cancelNote = ref('')
// What a cancellation gives back: everything still captured, as Airbnb's host cancellation does.
const refundable = computed(() => (booking.value?.payments ?? []).reduce((sum, entry) => sum + entry.payment.captured_amount - entry.payment.refunded_amount, 0))
const busy = ref<string | null>(null)
const actionAttempt = ref<{ draft: string; key: string } | null>(null)

const REVIEW_INVITATION_LABELS = { get sent() { return t('cms.sent') }, get submitted() { return t('cms.answered') }, get revoked() { return t('cms.withdrawn') }, get expired() { return t('cms.expired') } } as const
const reviewStateLabel = computed(() => {
  const invitation = booking.value?.review_invitation
  return invitation ? `${REVIEW_INVITATION_LABELS[invitation.state]} ${formatCreatedAt(invitation.at)}` : ''
})

function firstName(name: string) {
  return name.trim().split(/\s+/)[0] || name
}

function formatCreatedAt(value: string) {
  return formatTimestamp(value, registryLocale.value, 'UTC', { dateStyle: 'medium' })
}


function openCancel() {
  cancelNote.value = ''
  actionError.value = null
  cancelOpen.value = true
}

let accessChangeRevision = 0
watch(realtime.event, (event) => {
  if (!event || purchase || (booking.value && booking.value.organization_id !== event.organization_id)) return
  if (event.type === 'access.changed' || (event.type === 'CONVERSATION_LEAVE' && event.conversation_id === conversationId.value)) {
    accessChangeRevision++
    changeRetry.value = null
    changeResult.value = null
    clear()
    void refreshDetails()
  } else if (event.type === 'stay.changed' && stay.value && (event.booking_id === stay.value.booking_id || (event.booking_id === null && event.product_id === stay.value.product_id))) {
    void refreshDetails()
  } else if ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.scheduled && event.conversation_id === conversationId.value) {
    // A signature or a sent agreement is a message, so the record reads again with its agreement.
    if (booking.value || detail.value?.channel === 'airbnb' || agreementRead.value) void refreshDetails()
  }
})
watch(realtime.reconnectEpoch, epoch => {
  if (epoch > 0 && !purchase) void refreshDetails()
})

function selectAction(action: string) {
  if (action === 'cancel' && !booking.value?.guest_can_retry_cancellation) {
    openCancel()
  } else void runAction(action)
}

// A timed booking's note, or a managed stay's once it is no longer a request waiting on the guest's payment.
const note = computed(() => {
  if (props.personalScope || purchase) return null
  const timed = booking.value
  if (timed) return timed.type === 'booking' && timed.unit === 'slot' && timed.booking_id && timed.version !== null ? { id: timed.booking_id, version: timed.version, text: timed.private_notes ?? '' } : null
  const night = managedStay.value?.booking
  return night && !(night.status === 'pending' && night.respond_by) ? { id: night.booking_id, version: night.version, text: night.private_notes ?? '' } : null
})

async function savePrivateNote(input: { id: string; version: number; text: string }) {
  if (note.value?.id !== input.id) throw new Error(t('cms.the_reservation_is_no_longer_available_to_edit'))
  const revision = accessChangeRevision
  const { booking: saved } = await dashboardApi(dashboardBookingPath(input.id), {
    method: 'PATCH',
    body: { private_notes: input.text, version: input.version },
    validate: (value): value is { booking: { booking_id: string; private_notes: string | null; version: number } } =>
      isRecord(value) && isRecord(value.booking) && value.booking.booking_id === input.id
      && value.booking.private_notes === (input.text.trim() || null) && value.booking.version === input.version + 1,
  })
  const current = data.value
  const currentNote = note.value
  if (accessChangeRevision !== revision || !isDashboardBooking(current) || currentNote?.id !== input.id) {
    throw new Error(t('cms.reservation_access_changed_while_saving_the_note'))
  }
  if (currentNote.version > saved.version) return
  const updated = { ...current, booking: { ...current.booking, ...saved } }
  if (!isDashboardBooking(updated)) throw new Error(t('cms.the_reservation_could_not_be_updated_with_the_saved_note'))
  data.value = updated
}

const isCancelled = (value: unknown): value is { success: true } => isRecord(value) && value.success === true

async function updateStatus(action: string, record: Pick<DashboardBookingDetails, 'booking_id' | 'conversation_id' | 'version'>, note = '') {
  const revision = accessChangeRevision
  if (props.personalScope) {
    await applicationFetch(`/api/account/bookings/${encodeURIComponent(record.booking_id!)}/cancel`, {
      method: 'POST', body: { version: record.version }, validate: isCancelled,
    })
    await refreshNuxtData(`account-activity:${session.value.data?.user.id}`)
    await refreshDetails()
    return
  }
  const draft = JSON.stringify([record.conversation_id, action, note, record.version])
  if (actionAttempt.value?.draft !== draft) actionAttempt.value = { draft, key: crypto.randomUUID() }
  const request = { method: 'POST' as const, body: { version: record.version, idempotency_key: actionAttempt.value.key, ...(note ? { reason: note } : {}) } }
  const endpoint = `${dashboardBookingPath(record.booking_id!)}/${action}`
  if (stay.value) {
    const { booking: updated } = await dashboardApi(endpoint, { ...request, validate: isNightBooking })
    if ((action === 'confirm' && updated.request_status !== 'awaiting_payment') || (action === 'reject' && updated.status !== 'cancelled')) {
      throw new Error(t('cms.the_stay_request_did_not_reach_its_expected_state'))
    }
    await refreshDetails()
  } else {
    const updated = await dashboardApi(endpoint, { ...request, validate: isDashboardBooking })
    if (accessChangeRevision === revision) data.value = updated
  }
  actionAttempt.value = null
}

async function runAction(action: string) {
  const record = booking.value
  if (!record?.conversation_id) return
  await run(action, async () => {
    await updateStatus(action, record, action === 'cancel' ? cancelNote.value.trim() : '')
    cancelOpen.value = false
  }, t('cms.booking_update_failed'), false)
}
const confirmDialog = useOverlay().create(DashboardConfirmDialog)
const accountStay = computed(() => isAccountNightBooking(data.value) ? data.value : null)
const itineraryOpen = ref(false)
const dashboardStay = computed(() => isDashboardBooking(data.value) && 'home' in data.value ? data.value : null)
const managedStay = computed(() => dashboardStay.value?.manage ? dashboardStay.value : null)
const turnoverHome = computed(() => dashboardStay.value?.manage === false ? dashboardStay.value.home : null)
const stay = computed(() => accountStay.value?.booking ?? dashboardStay.value?.booking ?? null)
const readiness = computed(() => { const value = dashboardStay.value?.booking as { readiness?: unknown } | undefined; return isTurnoverReadiness(value?.readiness) ? value.readiness : null })
const detail = computed(() => accountStay.value?.booking ?? managedStay.value?.booking ?? null)
const pendingChanges = computed(() => managedStay.value?.booking.pending_changes ?? [])
const channelManaged = computed(() => detail.value !== null && isChannelManagedStay(detail.value))
const manage = computed(() => managedStay.value !== null)
// Ending a membership is a payments action; the server holds it to the same permission as a refund, as the refund row beside it is.
const canManageMembership = computed(() => !props.personalScope)
const recordHome = computed(() => accountStay.value?.home ?? managedStay.value?.home ?? null)
const itinerary = computed<ReservationItineraryDetails | null>(() => {
  const value = detail.value
  const home = recordHome.value
  if (value?.status === 'confirmed' && home && !channelManaged.value) {
    return {
      title: home.name, organizationName: home.organization_name, address: home.location?.address ? formatPostalAddress(home.location.address) : null,
      photoUrl: home.photo_urls[0] ?? null, hostName: home.host?.name ?? null, partySize: value.adults + value.children + value.infants,
      paid: [{ amount: value.paid_minor, currency: value.currency }],
      schedule: { unit: 'nights', checkInDate: value.check_in_date, checkOutDate: value.check_out_date, checkInTime: home.check_in_time, checkOutTime: home.check_out_time },
      houseManual: home.arrival_guide?.house_manual, houseRules: home.house_rules,
    }
  }
  const record = booking.value
  if (record?.type !== 'booking' || record.status !== 'confirmed' || !record.starts_at || !record.ends_at || record.party_size === null) return null
  const paid = new Map<string, number>()
  for (const { payment } of record.payments ?? []) {
    if (payment.captured_amount > 0) paid.set(payment.currency, (paid.get(payment.currency) ?? 0) + payment.captured_amount - payment.refunded_amount)
  }
  return {
    title: record.product_kind === 'table' ? record.location_title : record.name, organizationName: record.organization_name, address: record.location_address,
    photoUrl: record.resource_photo_urls[0] ?? null, hostName: record.host?.name ?? null, partySize: record.party_size,
    paid: Array.from(paid, ([currency, amount]) => ({ amount, currency })),
    schedule: { unit: 'slot', startsAt: record.starts_at, endsAt: record.ends_at, timezone: record.timezone },
  }
})
const itineraryAction: PanelAction = { get label() { return t('cms.get_a_pdf_for_visa_purposes') }, icon: 'i-lucide-file-text', run: () => { itineraryOpen.value = true }, testid: 'stay-itinerary' }

/** When the guest said they arrive, where that differs from the home's check-in clock. */
const arrivalTime = computed(() => {
  const value = stay.value
  if (!value || value.starts_at.length === 10) return null
  const local = new Intl.DateTimeFormat('en-GB', { timeZone: value.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value.starts_at))
  return local === (recordHome.value ?? turnoverHome.value)?.check_in_time ? null : formatTime(local, registryLocale.value)
})

// The host changes a stay they entered, its price with its dates; a channel's is changed on the channel.
const priceEditable = computed(() => Boolean(stay.value && !props.personalScope && manage.value && !channelManaged.value && hostActions.value.includes('edit')))
const reservationActions = computed<PanelAction[]>(() => {
  const actions: PanelAction[] = []
  if (guestManagement?.available.value) {
    actions.push({ label: manageGuestsLabel.value, icon: 'i-lucide-users-round', run: manageBookingParty })
  }
  if (stay.value) {
    if (props.personalScope) {
      if (canRequestChange.value && messageTo.value) {
        actions.push({ get label() { return t('cms.change_reservation') }, icon: 'i-lucide-pencil', to: { path: messageTo.value, query: { intent: 'booking-change' } }, testid: 'stay-change' })
      }
      if (buyerActions.value.some(action => ['withdraw', 'cancel', 'contact_host_cancel'].includes(action))) {
        actions.push({ get label() { return buyerActions.value.includes('withdraw') ? t('stay.withdraw_request') : t('cms.cancel_reservation') }, icon: 'i-lucide-ban', run: () => void cancelAsGuest(), testid: 'stay-cancel' })
      }
    } else if (manage.value && !channelManaged.value) {
      if (hostActions.value.includes('edit')) {
        actions.push({ get label() { return t('cms.change_dates_guests_and_price') }, icon: 'i-lucide-pencil', to: { path: `${editorPath.value}/dates`, query: route.query }, testid: 'stay-change' })
      }
      if (hostActions.value.includes('cancel')) {
        actions.push({ get label() { return t('cms.cancel_reservation') }, icon: 'i-lucide-ban', run: () => void cancelStay(), testid: 'stay-cancel' })
      }
    }
    if (!props.personalScope && manage.value && hostActions.value.includes('release_nights')) {
      actions.push({ get label() { return t('cms.release_remaining_nights') }, icon: 'i-lucide-calendar-minus', run: () => void releaseRemainingNights(), testid: 'stay-early-checkout' })
    }
    if (itinerary.value) actions.push(itineraryAction)
    return actions
  }

  const record = booking.value
  if (!record?.conversation_id || !presentation.value) return actions
  if (props.personalScope ? buyerActions.value.includes('request_change') : canChangeBooking.value) {
    const to = props.personalScope
      ? { path: messageTo.value!, query: { intent: 'booking-change' } }
      : { path: `${editorPath.value}/change`, query: route.query }
    actions.push({ get label() { return t('cms.change_value_1', { value_1: noun.value }) }, icon: 'i-lucide-pencil', to })
  }

  if (props.personalScope) {
    if (buyerActions.value.includes('retry_cancel')) {
      actions.push({ get label() { return t('cms.retry_deposit_refund') }, icon: 'i-lucide-refresh-cw', run: () => selectAction('cancel') })
    } else if (buyerActions.value.includes('cancel')) {
      actions.push({ get label() { return t('cms.cancel_value_1', { value_1: noun.value }) }, icon: 'i-lucide-ban', run: () => selectAction('cancel') })
    }
  } else if (!record.complete) {
    if (record.status === 'pending') {
      actions.push(
        { get label() { return t('cms.confirm_value_1', { value_1: noun.value }) }, icon: 'i-lucide-calendar-check', run: () => selectAction('confirm') },
        { get label() { return t('cms.decline_value_1', { value_1: noun.value }) }, icon: 'i-lucide-calendar-x', run: () => selectAction('reject') },
      )
    } else if (record.status === 'confirmed') {
      actions.push({ get label() { return t('cms.cancel_value_1', { value_1: noun.value }) }, icon: 'i-lucide-ban', run: () => selectAction('cancel') })
    }
  }
  // Airbnb's travel itinerary is for a trip; a law firm's consultation is not one.
  if (itinerary.value && normalizeVertical(record.vertical) !== 'service') actions.push(itineraryAction)
  return actions
})

const contact = computed(() => {
  const links: PanelLink[] = []
  const contactName = props.personalScope ? t('stay.host_noun') : recordCopy.value?.guestLabel ?? t('cms.guest_84983c')
  if (messageTo.value && !route.meta.dashboardThirdPane) {
    links.push({
      get label() { return props.personalScope ? t('stay.message_host') : t('cms.message_value_1', { value_1: contactName }) },
      icon: 'i-lucide-message-circle',
      to: messageTo.value,
      testid: stay.value ? 'stay-message' : undefined,
    })
  }
  if (contactCallTo.value) {
    links.push({ get label() { return t('cms.call_value_1', { value_1: contactName }) }, icon: 'i-lucide-phone', to: contactCallTo.value, testid: stay.value ? 'stay-call' : undefined })
  }
  return links
})

function reservationDay(date: string) {
  return formatCalendarDate(date, registryLocale.value, { weekday: 'short', month: 'short', day: 'numeric' })
}

const panel = computed(() => {
  const value = stay.value
  const place = recordHome.value
  const turnover = turnoverHome.value
  const home = place ?? turnover
  const record = booking.value
  const guide = place?.arrival_guide
  const checkInMethod = guide?.check_in_method ?? turnover?.check_in_method
  const method = checkInMethod ? stayCheckInMethods(registryLocale.value)[checkInMethod].label : null
  const location = purchase ? null : record?.location_title
  const address = place?.location?.address ? formatPostalAddress(place.location.address) : record?.location_address
  const editor = value && `/dashboard/${encodeURIComponent(String(route.params.org_slug))}/products/${encodeURIComponent(value.product_id)}`
  if (!value && !record) return null

  const rows: PanelShortcut[] = []
  if (value && !turnover) {
    if (address || guide?.directions || !props.personalScope) {
      rows.push({ get label() { return t('cms.getting_there') }, icon: 'i-lucide-map-pin', detail: address,
        ...(props.personalScope ? { href: '#getting-there' } : { to: `${editor}/directions` }) })
    }
    if (guide?.check_in_instructions || guide?.wifi_network || guide?.wifi_password || !props.personalScope) {
      rows.push({ get label() { return t('cms.how_to_get_inside') }, icon: 'i-lucide-key-round', get detail() { return t('cms.easy_check_in_details') },
        ...(props.personalScope ? { run: () => { guideSection.value = 'check-in' } } : { to: `${editor}/check-in-method` }) })
    }
    if (guide?.house_manual || place?.house_rules.length || place?.safety.length || !props.personalScope) {
      rows.push({ get label() { return t('cms.house_rules') }, icon: 'i-lucide-book-open', get detail() { return t('cms.smooth_stay_details') },
        ...(props.personalScope ? { href: '#rules-and-instructions' } : { to: `${editor}/house-rules` }) })
    }
    if (guide?.checkout_instructions.length) {
      rows.push({ get label() { return t('cms.checkout_details') }, icon: 'i-lucide-door-open', get detail() { return t('cms.how_to_check_out') },
        run: () => { guideSection.value = 'checkout' } })
    } else if (!props.personalScope) {
      rows.push({ get label() { return t('cms.checkout_details') }, icon: 'i-lucide-door-open', get detail() { return t('cms.how_to_check_out') }, to: `${editor}/checkout-instructions` })
    }
  } else if (!value && (location || address)) {
    rows.push({ get label() { return t('cms.getting_there') }, icon: 'i-lucide-map-pin', detail: address ?? location, href: '#getting-there' })
  }
  if (!purchase) rows.push({ get label() { return t('cms.get_help') }, icon: 'i-lucide-life-buoy', get detail() { return t('cms.contact_support') }, href: '#reservation-support' })
  const when = value ? [
    {
      get label() { return t('cms.check_in') },
      value: reservationDay(value.check_in_date),
      detail: home?.check_in_time ? formatTime(home.check_in_time, registryLocale.value) : null,
    },
    { get label() { return t('cms.checkout') }, value: reservationDay(value.check_out_date), detail: home?.check_out_time ? formatTime(home.check_out_time, registryLocale.value) : null },
  ] : record && !purchase ? [
    { get label() { return t('cms.date') }, value: reservationDay(record.booking_date), detail: null },
    { get label() { return t('cms.time') }, value: formattedTime.value, detail: null },
  ] : []
  const bookingId = value?.booking_id ?? record?.booking_id

  return {
    photos: place?.photo_urls ?? (turnover?.image_url ? [turnover.image_url] : record?.resource_photo_urls ?? []),
    title: home?.name ?? (record?.product_kind === 'table' ? record.location_title : record?.name),
    purchaseDate: purchase && record ? `Paid ${formatCreatedAt(record.created_at)}` : null,
    host: value ? place?.host : record?.host,
    coHosts: place?.co_hosts ?? [],
    when,
    rows,
    guests: value
      ? `${guestCount.value} ${guestCount.value === 1 ? 'guest' : 'guests'}`
      : record?.party_size != null ? presentation.value?.formatCount(record.party_size) : null,
    code: detail.value?.channel_booking_id ?? bookingId?.slice(0, 8).toUpperCase(),
    actions: reservationActions.value,
    contact: contact.value,
    location,
    address,
    pin: place?.location && place.location.latitude !== null && place.location.longitude !== null
      ? { latitude: place.location.latitude, longitude: place.location.longitude } : record?.location_pin,
    mapsUrl: place?.location?.maps_url ?? record?.location_maps_url,
    listingUrl: place?.listing ? new URL(STAY_PRESENTATION.productPath('', place.listing.slug), tenantOrganizationOrigin({
      platformDomain: String(runtimeConfig.public.platformDomain),
      freeOrganizationDomain: String(runtimeConfig.public.freeOrganizationDomain),
      subdomain: place.listing.subdomain,
      canonicalDomain: place.listing.canonical_domain,
    })).href : null,
    policy: policy.value ? (props.personalScope ? policy.value.terms[0] : `${policy.value.label} · ${policy.value.summary}`) : cancellationSummary.value,
    guide: home ? {
      directions: guide?.directions,
      method,
      instructions: guide?.check_in_instructions ?? turnover?.check_in_instructions,
      manual: guide?.house_manual,
      rules: place?.house_rules ?? [],
      wifi: guide && (guide.wifi_network || guide.wifi_password) ? { network: guide.wifi_network, password: guide.wifi_password } : null,
      safety: place?.safety ?? [],
      checkout: guide?.checkout_instructions ?? [],
      checkoutEditor: !props.personalScope && manage.value && editor ? `${editor}/checkout-instructions` : null,
    } : null,
  }
})
const cancellation = computed(() => accountStay.value?.cancellation ?? null)
const buyerActions = computed(() => accountStay.value?.booking.available_actions ?? (props.personalScope ? booking.value?.available_actions ?? [] : []))
const canRequestChange = computed(() => buyerActions.value.includes('request_change') && Boolean(messageTo.value))
const policy = computed(() => detail.value?.cancellation_policy ? bookedPolicyTerms(detail.value.cancellation_policy, registryLocale.value) : null)
const paymentPath = (paymentId: string) => `/dashboard/${route.params.org_slug}/bookings/payment/${encodeURIComponent(paymentId)}`
const channelName = computed(() => detail.value ? detail.value.channel === 'direct' ? t('cms.you_08b041') : STAY_CHANNEL_LABELS[detail.value.channel] : '')
/**
 * Who the stay is for. A stay made here always names its guest, so one without
 * is missing data; a channel may send a stay without a name, which is said as
 * such rather than given one.
 */
type GuestIdentity = { state: 'loading' } | { state: 'named'; name: string } | { state: 'not-provided' } | { state: 'missing' } | { state: 'unnamed' }
const guest = computed<GuestIdentity>(() => {
  const value = detail.value
  // A turnover carries the guest's first name and nothing about who booked it.
  if (!value) return !stay.value ? { state: 'loading' } : stay.value.guest_name ? { state: 'named', name: stay.value.guest_name } : { state: 'unnamed' }
  if (value.owner === 'app' && !value.guest_name) return { state: 'missing' }
  return value.guest_name ? { state: 'named', name: value.guest_name } : { state: 'not-provided' }
})
const guestCount = computed(() => detail.value?.party_size ?? (stay.value ? stay.value.adults + stay.value.children : 0))
const paymentProcessing = computed(() => accountStay.value?.payment_processing === true)
const requestStatus = computed(() => detail.value?.request_status)
const hostActions = computed(() => managedStay.value?.booking.available_actions ?? [])
const pageTitle = computed(() => purchase ? timedTitle.value : t('cms.reservation_b456e6'))
const statusLabel = computed(() => {
  if (purchase) return null
  if (paymentProcessing.value) return t('payment.processing')
  if (requestStatus.value === 'awaiting_payment') return t('stay.awaiting_payment')
  if (requestStatus.value === 'awaiting_approval') return t('stay.awaiting_approval')
  const status = stay.value?.status ?? booking.value?.status
  if (status === 'cancelled') return t('cms.cancelled')
  if (status === 'pending') return t('cms.awaiting_review')
  return null
})

function money(minor: number): string {
  const currency = detail.value?.currency
  if (!isCurrencyCode(currency)) throw new Error(t('cms.unsupported_stay_currency_value_1', { value_1: String(currency) }))
  return `${minor < 0 ? '−' : ''}${formatMinorAmount(Math.abs(minor), currency, registryLocale.value)}`
}
function methodLabel(method: StayPaymentMethod) { return stayPaymentMethodLabels(registryLocale.value)[method] }
/** A session booking's amounts, in the currency its total was set in. */
function balanceMoney(minor: number): string {
  const currency = booking.value?.type === 'booking' ? booking.value.balance?.currency : null
  if (!isCurrencyCode(currency)) throw new Error(t('cms.unsupported_booking_currency_value_1', { value_1: String(currency) }))
  return `${minor < 0 ? '−' : ''}${formatMinorAmount(Math.abs(minor), currency, registryLocale.value)}`
}
const LEDGER_LABELS = { get paid() { return t('cms.paid') }, get partial() { return t('cms.partial') }, get due() { return t('cms.due') }, get overdue() { return t('cms.overdue') }, get upcoming() { return t('cms.upcoming') } } as const
const PAYMENT_STATUS_LABELS = { get paid() { return t('cms.paid') }, get overpaid() { return t('cms.paid') }, get partial() { return t('cms.partly_paid') }, get unpaid() { return t('cms.unpaid') } } as const
const PAYMENT_STATUS_COLORS = { paid: 'success', overpaid: 'success', partial: 'warning', unpaid: 'error' } as const
const LEDGER_COLORS = { paid: 'success', partial: 'warning', due: 'neutral', overdue: 'error', upcoming: 'neutral' } as const
/** A period's last night: the day before the next one starts. */
function previousDay(date: string) {
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
}

const changeRetry = ref<{ messageId: string; decision: 'accept' | 'decline' } | null>(null)
// The payment day defaults to today where the home is; one key per payment being entered, kept across retries.
const homeToday = () => stay.value ? localDateAt(new Date(), stay.value.timezone) : booking.value?.timezone ? localDateAt(new Date(), booking.value.timezone) : ''

async function run(key: string, action: () => Promise<unknown>, failure: string, reload = true) {
  if (busy.value) return
  busy.value = key
  actionError.value = null
  try {
    await action()
    if (reload) await refreshDetails()
  } catch (cause) {
    const details = cause instanceof ApiClientError ? (isRecord(cause.data.data) ? cause.data.data : cause.data) : null
    const approval = typeof details?.financial_approval_url === 'string' ? details.financial_approval_url : null
    if (approval) {
      await navigateTo(approval)
      return
    }
    actionError.value = getErrorMessage(cause, failure)
    if (cause instanceof ApiClientError && (cause.code === 'CHANGE_REQUEST_RESOLVED' || cause.data.committed === true || (isRecord(cause.data.data) && cause.data.data.committed === true))) {
      try {
        await refreshDetails()
      } catch (readError) {
        actionError.value += ` ${getErrorMessage(readError, t('cms.the_saved_booking_could_not_be_reloaded'))}`
      }
    }
  } finally {
    busy.value = null
  }
}

async function answerStayChange(messageId: string, decision: 'accept' | 'decline') {
  if (busy.value !== null || !detail.value) return
  const { booking_id: bookingId, conversation_id: conversationId } = detail.value
  const accessRevision = accessChangeRevision
  changeRetry.value = null
  changeResult.value = null
  await run(`${decision}-${messageId}`, async () => {
    try {
      await dashboardApi(`${dashboardBookingPath(bookingId)}/${decision}_change`, {
        method: 'POST',
        body: { message_id: messageId },
        validate: (value): value is undefined => value === undefined,
      })
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === 'STAY_CHANGE_INCOMPLETE' && accessRevision === accessChangeRevision && detail.value?.conversation_id === conversationId) {
        changeRetry.value = { messageId, decision }
      }
      throw cause
    }
    if (accessRevision !== accessChangeRevision || detail.value?.conversation_id !== conversationId) return
    changeRetry.value = null
    changeResult.value = decision === 'accept' ? t('booking.change_guest_accepted', { channel: 'Airbnb' }) : t('booking.change_declined')
  }, t('booking.change_failed'))
}

/** The payment step's write: money the host received or refunded offline, recorded on the stay. */
async function recordStayPayment(input: { amount: string; method: StayPaymentMethod; paid_on: string; reference: string; period_start: string; idempotency_key: string }) {
  const value = detail.value
  if (!value || isChannelManagedStay(value) || !isCurrencyCode(value.currency)) throw new Error(t('cms.this_stay_records_no_payments_here'))
  const typed = input.amount.trim()
  const negative = typed.startsWith('-')
  const minor = majorAmountToMinor(negative ? typed.slice(1) : typed, value.currency as Parameters<typeof majorAmountToMinor>[1])
  await dashboardApi(`${dashboardBookingPath(value.booking_id)}/payments`, {
    method: 'POST', validate: isNightBooking,
    body: { amount_minor: negative ? -minor : minor, method: input.method, paid_on: input.paid_on, reference: input.reference || undefined, period_start: input.period_start || undefined, idempotency_key: input.idempotency_key },
  })
  await refreshDetails()
}

/** The payment step's write for a session booked with a deposit: money received toward its balance (#2179). */
async function recordSessionPayment(input: { amount: string; method: StayPaymentMethod; paid_on: string; reference: string; idempotency_key: string }) {
  const value = booking.value
  const currency = value?.type === 'booking' ? value.balance?.currency : null
  if (!value || !isCurrencyCode(currency)) throw new Error(t('cms.this_booking_records_no_payments_here'))
  const typed = input.amount.trim()
  const negative = typed.startsWith('-')
  const minor = majorAmountToMinor(negative ? typed.slice(1) : typed, currency)
  await dashboardApi(`${dashboardBookingPath(props.bookingId)}/payments`, {
    method: 'POST', validate: isSessionMoney,
    body: { amount_minor: negative ? -minor : minor, method: input.method, paid_on: input.paid_on, reference: input.reference || undefined, idempotency_key: input.idempotency_key },
  })
  await refreshDetails()
}
const isSessionMoney = (value: unknown): value is { paid_minor: number; total_minor: number } => isRecord(value) && Number.isSafeInteger(value.paid_minor) && Number.isSafeInteger(value.total_minor)
async function deleteSessionPayment(paymentId: string) {
  await run(paymentId, () => dashboardApi(`${dashboardBookingPath(props.bookingId)}/payments/${encodeURIComponent(paymentId)}`, { method: 'DELETE', validate: isSessionMoney }), t('cms.payment_delete_failed'))
}

async function deletePayment(paymentId: string) {
  const value = detail.value
  if (!value || isChannelManagedStay(value)) return
  await run(paymentId, () => dashboardApi(`${dashboardBookingPath(value.booking_id)}/payments/${encodeURIComponent(paymentId)}`, { method: 'DELETE', validate: isNightBooking }), t('cms.payment_delete_failed'))
}

/** The Change reservation step's write: new dates, guests and price for a stay the business made, under the version the step was opened on. */
async function changeStay(input: StayChangeInput) {
  const value = detail.value
  if (!value) throw new Error(t('cms.the_stay_is_not_loaded'))
  const revision = accessChangeRevision
  const response = await dashboardApi(`${dashboardBookingPath(value.booking_id)}/move`, {
    method: 'POST', validate: isNightBooking, body: input,
  })
  const saved = response.booking
  const current = managedStay.value
  if (accessChangeRevision !== revision || !current || current.booking.booking_id !== saved.booking_id) {
    throw new Error(t('cms.reservation_access_changed_while_saving'))
  }
  if (current.booking.version <= saved.version) {
    data.value = { ...current, booking: { ...current.booking, ...saved } }
    realtime.savedReservation.value = saved
  }
  return savedStayExtension(response)
}

// A stay the business recorded names its guest here; a channel's guest is the channel's, and a request waiting on the guest is edited once they pay.
const stayGuest = computed(() => {
  const value = managedStay.value?.booking
  return value && value.channel === 'direct' && value.status !== 'cancelled' && !(value.status === 'pending' && value.respond_by) ? { version: value.version, name: value.guest_name ?? '', email: value.guest_email, phone: value.guest_phone } : null
})

/** Saved against the version the Guest leaf opened, so a newer edit is refused rather than overwritten. */
async function saveStayGuest(input: { version: number; guest_name: string; guest_email: string | null; guest_phone: string | null }) {
  const value = detail.value
  if (!value || !stayGuest.value) throw new Error(t('cms.the_stay_is_not_loaded'))
  await dashboardApi(dashboardBookingPath(value.booking_id), { method: 'PATCH', validate: isNightBooking, body: input })
  // Whether the guest can be messaged is decided by the server from the saved contact.
  await refreshDetails()
}

async function releaseRemainingNights() {
  const value = detail.value
  if (!value || !hostActions.value.includes('release_nights')) return
  if (!await confirmDialog.open({
    get title() { return t('cms.has_the_guest_checked_out') },
    get description() { return t('cms.the_calendar_releases_the_remaining_nights_starting_today_the_airbnb_reservation_keeps') },
    get confirmLabel() { return t('cms.release_remaining_nights') }, get cancelLabel() { return t('cms.keep_nights_blocked') },
  })) return
  await run('move', async () => {
    const checkout = localDateAt(new Date(), value.timezone)
    const { booking: saved } = await dashboardApi(`${dashboardBookingPath(value.booking_id)}/early-checkout`, {
      method: 'POST', validate: isNightBooking, body: { version: value.version, actual_check_out_date: checkout },
    })
    if (saved.actual_check_out_date !== checkout || saved.check_out_date !== value.check_out_date) {
      throw new Error(t('cms.the_server_did_not_confirm_the_early_checkout'))
    }
    await refreshDetails()
  }, t('cms.remaining_nights_release_failed'), false)
}

async function cancelStay() {
  const value = detail.value
  if (!value || isChannelManagedStay(value)) return
  const held = value.online_payments.reduce((sum, online) => sum + online.captured_minor - online.refunded_minor, 0)
  const description = held > 0
    ? t('cms.cancel_stay_refund_details', { guest: guest.value.state === 'named' ? guest.value.name : t('cms_metadata.today.the_guest'), amount: money(held) })
    : value.request_status ? t('cms.cancel_stay_request_details') : t('cms.cancel_stay_details')
  if (!await confirmDialog.open({ get title() { return guest.value.state === 'named' ? t('cms.cancel_value_1_s_stay', { value_1: guest.value.name }) : t('cms.cancel_this_stay') }, description, get confirmLabel() { return t('cms.cancel_stay') }, get cancelLabel() { return t('cms.keep_stay') } })) return
  await run('cancel', () => updateStatus('cancel', value), t('cms.stay_cancel_failed'), false)
}

async function decide(action: 'confirm' | 'reject') {
  const value = detail.value
  if (!value || !hostActions.value.includes(action) || busy.value) return
  const label = action === 'confirm' ? t('stay.approve_request') : t('stay.decline_request')
  if (action === 'reject' && !await confirmDialog.open({ title: label, description: '', confirmLabel: label, cancelLabel: t('stay.keep_request') })) return
  await run(action, () => updateStatus(action, value), 'The stay request could not be updated.', false)
}

async function payForStay() {
  if (!stay.value || busy.value) return
  busy.value = 'pay'
  actionError.value = null
  try {
    const { pay_url } = await applicationFetch(`/api/account/bookings/${encodeURIComponent(stay.value.booking_id)}/pay`, {
      method: 'POST',
      validate: (response): response is { pay_url: string } => isRecord(response) && typeof response.pay_url === 'string',
    })
    await navigateTo(pay_url, { external: true })
  } catch (cause) {
    actionError.value = getErrorMessage(cause, t('payment.unavailable'))
  } finally {
    busy.value = null
  }
}

/** The guest cancels their own stay; the policy they booked under decides what comes back. */
async function cancelAsGuest() {
  const value = detail.value
  const quote = cancellation.value
  if (!value || isChannelManagedStay(value) || !value.conversation_id) return
  const pending = buyerActions.value.includes('withdraw')
  if (buyerActions.value.includes('contact_host_cancel')) {
    if (messageTo.value && await confirmDialog.open({ get title() { return t('cms.cancel_reservation') }, get description() { return t('cms.contact_your_host_to_cancel_this_reservation') },
      confirmLabel: t('stay.message_host'), get cancelLabel() { return t('cms.keep_reservation') } })) await navigateTo(messageTo.value)
    return
  }
  let description = ''
  if (!pending && quote) {
    if (quote.refund_minor === quote.paid_minor) description = t('cms.cancel_refund_full', { amount: money(quote.paid_minor) })
    else {
      const terms = policy.value
      if (!terms) throw new Error('A refund quote has no cancellation policy')
      description = quote.refund_minor > 0
        ? t('cms.cancel_refund_partial', { policy: terms.label, refund: money(quote.refund_minor), paid: money(quote.paid_minor) })
        : t('cms.cancel_refund_none', { policy: terms.label, paid: money(quote.paid_minor) })
    }
  }
  if (!await confirmDialog.open({ get title() { return pending ? t('stay.withdraw_request_title') : t('cms.cancel_your_stay') }, description,
    get confirmLabel() { return pending ? t('stay.withdraw_request') : t('cms.cancel_stay') }, get cancelLabel() { return pending ? t('stay.keep_request') : t('cms.keep_stay') } })) return
  await run('cancel', () => updateStatus('cancel', value), t('cms.your_stay_cancel_failed'), false)
}

provide(bookingEditorKey, {
  bookingType: props.bookingType,
  refresh: async () => { await refreshDetails() },
  booking,
  noun,
  messageTo,
  callTo,
  firstName,
  formatCreatedAt,
  note,
  savePrivateNote,
  stayPayment: {
    currency: computed(() => detail.value?.currency ?? (booking.value?.type === 'booking' ? booking.value.balance?.currency : null) ?? null), today: homeToday,
    months: computed(() => detail.value?.installments ?? null),
    record: (input: Parameters<typeof recordStayPayment>[0]) => detail.value ? recordStayPayment(input) : recordSessionPayment(input),
  },
  agreement: computed(() => {
    const read = agreementRead.value
    const view = panel.value
    if (!read?.signers || !conversationId.value || !agreementLabelText.value || !view) return null
    return { conversationId: conversationId.value, label: agreementLabelText.value, title: view.title ?? agreementLabelText.value, when: view.when, current: read.agreement, signers: read.signers, template: read.template }
  }),
  deposit: computed(() => {
    const current = depositRead.value
    if (props.personalScope || !current) return null
    const timezone = stay.value?.timezone ?? booking.value?.timezone
    if (!timezone) throw new Error(t('cms.a_booking_with_a_deposit_has_no_timezone_to_date_its_entries'))
    return { bookingId: props.bookingId, current, today: localDateAt(new Date(), timezone) }
  }),
  stayChange: { stay: computed(() => detail.value ? { version: detail.value.version, check_in_date: detail.value.check_in_date, check_out_date: detail.value.check_out_date, adults: detail.value.adults, children: detail.value.children, total_minor: detail.value.total_minor, monthly_rate_minor: detail.value.monthly_rate_minor } : null),
    currency: computed(() => detail.value?.currency ?? null), save: changeStay },
  stayGuest: { guest: stayGuest, save: saveStayGuest },
})
</script>
