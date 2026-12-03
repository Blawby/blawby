<template>
  <DashboardLeafPanel
    id="booking-deposit-panel"
    :title="deposit?.label ?? $t('cms.deposit')"
    :lead="deposit ? $t('cms.what_you_ask_for_and_what_you_received_returned_or_kept_blawby') : undefined"
    :save-label="null"
    :footer="false"
    :error="deposit ? error : $t('cms.this_booking_has_no_price_so_it_has_no_deposit')"
  >
    <template v-if="deposit && currency">
      <div class="divide-y divide-default border-y border-default">
        <button type="button" :class="rowClass" data-testid="deposit-required" @click="openRequired">
          <span class="min-w-0 flex-1">
            <span class="block font-medium">{{ $t('cms.amount_you_ask_for') }}</span>
            <span class="block text-sm text-muted">{{ deposit.required_minor === null ? $t('cms_semantics.no_deposit') : money(deposit.required_minor) }}</span>
          </span>
          <UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
        </button>
        <div class="flex items-center justify-between py-4 text-sm">
          <span class="font-medium text-highlighted">{{ $t('cms.held_now') }}</span>
          <span class="text-highlighted" data-testid="deposit-held">{{ money(deposit.held_minor) }}</span>
        </div>
      </div>

      <h3 class="mt-6 text-sm font-semibold text-highlighted">{{ $t('cms.recorded') }}</h3>
      <ul v-if="deposit.entries.length" class="mt-2 divide-y divide-default" data-testid="deposit-entries">
        <li v-for="entry in deposit.entries" :key="entry.id" class="flex items-start gap-3 py-3 text-sm">
          <span class="min-w-0 flex-1">
            <span class="block text-highlighted">{{ KIND_LABELS[entry.kind] }} · {{ money(entry.amount_minor) }}</span>
            <span class="block text-muted">{{ day(entry.paid_on) }}<template v-if="entry.kind !== 'withheld'"> · {{ METHOD_LABELS[entry.method] }}</template><template v-if="entry.reference"> · {{ entry.reference }}</template></span>
            <span v-if="entry.note" class="block text-muted">{{ entry.note }}</span>
          </span>
          <UButton icon="i-lucide-trash-2" color="neutral" variant="ghost" :aria-label="$t('cms.remove_value_1_of_value_2', { value_1: KIND_LABELS[entry.kind].toLowerCase(), value_2: money(entry.amount_minor) })" :loading="removing === entry.id" @click="removeEntry(entry)" />
        </li>
      </ul>
      <DashboardEmptyState v-else illustration="/images/empty-states/payments.webp" :title="$t('cms.nothing_recorded_yet')" />

      <div class="mt-4 divide-y divide-default border-t border-default">
        <button v-for="kind in DEPOSIT_ENTRY_KINDS" :key="kind" type="button" :class="rowClass" :disabled="kind !== 'received' && deposit.held_minor === 0" :data-testid="`deposit-${kind}`" @click="openEntry(kind)">
          <UIcon :name="KIND_ICONS[kind]" class="size-5 shrink-0" /><span class="min-w-0 flex-1">{{ ACTION_LABELS[kind] }}</span><UIcon name="i-lucide-chevron-right" class="size-4 text-muted" />
        </button>
      </div>
    </template>

    <DashboardListItemDialog v-model:open="requiredOpen" :title="$t('cms.amount_you_ask_for')" :save-label="$t('cms.save')" :saving="saving" :removable="deposit?.required_minor != null" :removing="saving" :error="dialogError" @save="saveRequired(requiredDraft)" @remove="saveRequired(null)">
      <UFormField :label="$t('cms.amount_value_1', { value_1: currency })">
        <UInput v-model="requiredDraft" inputmode="decimal" autocomplete="off" data-testid="deposit-required-input" />
      </UFormField>
    </DashboardListItemDialog>

    <DashboardListItemDialog v-model:open="entryOpen" :title="entryKind ? ACTION_LABELS[entryKind] : ''" :save-label="$t('cms.record')" :saving="saving" :save-disabled="!entryDraft.amount || (entryKind === 'withheld' && !entryDraft.note.trim())" :error="dialogError" @save="saveEntry">
      <div class="space-y-4">
        <UFormField :label="$t('cms.amount_value_1', { value_1: currency })" :hint="entryKind !== 'received' && deposit ? $t('cms.value_1_held', { value_1: money(deposit.held_minor) }) : undefined">
          <UInput v-model="entryDraft.amount" inputmode="decimal" autocomplete="off" data-testid="deposit-entry-amount" />
        </UFormField>
        <UFormField v-if="entryKind !== 'withheld'" :label="$t('cms.how')">
          <USelect v-model="entryDraft.method" :items="DEPOSIT_METHODS.map(value => ({ value, label: METHOD_LABELS[value] }))" class="w-full" />
        </UFormField>
        <UFormField :label="$t('cms.date')">
          <UInput v-model="entryDraft.paid_on" type="date" />
        </UFormField>
        <UFormField v-if="entryKind !== 'withheld'" :label="$t('cms.reference')" :hint="$t('cms.optional')">
          <UInput v-model="entryDraft.reference" autocomplete="off" />
        </UFormField>
        <UFormField :label="entryKind === 'withheld' ? $t('cms.what_it_was_kept_for') : $t('cms.note')" :hint="entryKind === 'withheld' ? undefined : $t('cms.optional')">
          <UTextarea v-model="entryDraft.note" :rows="3" class="w-full" data-testid="deposit-entry-note" />
        </UFormField>
      </div>
    </DashboardListItemDialog>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { bookingEditorKey } from '~/components/dashboard/BookingDetails.vue'
import DashboardListItemDialog from '~/components/dashboard/DashboardListItemDialog.vue'
import { isCurrencyCode } from '~/shared/currencies'
import { DEPOSIT_ENTRY_KINDS, DEPOSIT_METHODS, isBookingDeposit, type DepositEntry, type DepositEntryKind, type DepositMethod } from '~/shared/deposits'
import { formatMinorAmount, majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
import { isRecord } from '~/utils/api-clients'
import { getErrorMessage } from '~/utils/errors'
const { t, locale } = useI18n()


definePageMeta({ layout: 'dashboard' })

const KIND_LABELS: Record<DepositEntryKind, string> = { get received() { return t('cms.received') }, get returned() { return t('cms.returned') }, get withheld() { return t('cms.kept') } }
const ACTION_LABELS: Record<DepositEntryKind, string> = { get received() { return t('cms.record_money_received') }, get returned() { return t('cms.record_money_returned') }, get withheld() { return t('cms.keep_part_of_it') } }
const KIND_ICONS: Record<DepositEntryKind, string> = { received: 'i-lucide-arrow-down-left', returned: 'i-lucide-arrow-up-right', withheld: 'i-lucide-hand-coins' }
const METHOD_LABELS: Record<DepositMethod, string> = { get cash() { return t('cms.cash') }, get bank_transfer() { return t('cms.bank_transfer') }, get card_external() { return t('cms.card_outside_blawby') }, get other() { return t('cms.other') } }
const rowClass = 'flex w-full items-center gap-3 py-4 text-left text-sm text-highlighted disabled:opacity-50'

const editor = inject(bookingEditorKey, null)
const dashboardApi = useDashboardApi()
const context = computed(() => editor?.deposit.value ?? null)
const deposit = computed(() => context.value?.current ?? null)
const currency = computed(() => {
  const code = deposit.value?.currency
  if (code === undefined) return null
  if (!isCurrencyCode(code)) throw new Error(t('cms.unsupported_deposit_currency_value_1', { value_1: code }))
  return code
})
const money = (minor: number) => formatMinorAmount(minor, currency.value!, locale.value)
const day = (date: string) => new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))

const error = ref('')
const dialogError = ref('')
const saving = ref(false)
const removing = ref<string | null>(null)

const requiredOpen = ref(false)
const requiredDraft = ref('')
function openRequired() {
  requiredDraft.value = deposit.value?.required_minor != null ? minorAmountToMajor(deposit.value.required_minor, currency.value!) : ''
  dialogError.value = ''
  requiredOpen.value = true
}

function minorFrom(value: string) {
  const minor = majorAmountToMinor(value.trim(), currency.value!)
  if (minor <= 0) throw new Error(t('cms.enter_an_amount_above_zero'))
  return minor
}

function base() {
  return `/api/dashboard/bookings/${encodeURIComponent(context.value!.bookingId)}/deposit`
}

async function write(run: () => Promise<unknown>, onDone: () => void) {
  saving.value = true
  dialogError.value = ''
  try {
    await run()
    await editor!.refresh()
    onDone()
  } catch (failure) {
    dialogError.value = getErrorMessage(failure, t('cms.the_deposit_could_not_be_saved'))
  } finally {
    saving.value = false
  }
}

function saveRequired(value: string | null) {
  void write(async () => {
    const answer = await dashboardApi(base(), { method: 'PUT', body: { deposit_minor: value === null ? null : minorFrom(value) }, validate: isRecord })
    if (answer.deposit !== null && !isBookingDeposit(answer.deposit)) throw new Error(t('cms.the_saved_deposit_could_not_be_read_back'))
  }, () => { requiredOpen.value = false })
}

const entryOpen = ref(false)
const entryKind = ref<DepositEntryKind | null>(null)
const entryDraft = reactive({ amount: '', method: 'bank_transfer' as DepositMethod, paid_on: '', reference: '', note: '', key: '' })
function openEntry(kind: DepositEntryKind) {
  const value = deposit.value!
  // Received opens with what is still owed; returned with what is held.
  const suggested = kind === 'received' ? Math.max((value.required_minor ?? 0) - value.held_minor - value.returned_minor - value.withheld_minor, 0) : kind === 'returned' ? value.held_minor : 0
  Object.assign(entryDraft, { amount: suggested > 0 ? minorAmountToMajor(suggested, currency.value!) : '', method: 'bank_transfer', paid_on: context.value!.today, reference: '', note: '', key: crypto.randomUUID() })
  entryKind.value = kind
  dialogError.value = ''
  entryOpen.value = true
}

function saveEntry() {
  const kind = entryKind.value!
  void write(async () => {
    await dashboardApi(`${base()}/entries`, {
      method: 'POST', validate: isRecord,
      body: {
        kind, amount_minor: minorFrom(entryDraft.amount), method: kind === 'withheld' ? undefined : entryDraft.method, paid_on: entryDraft.paid_on,
        reference: entryDraft.reference.trim() || null, note: entryDraft.note.trim() || null, idempotency_key: entryDraft.key,
      },
    })
  }, () => { entryOpen.value = false })
}

async function removeEntry(entry: DepositEntry) {
  removing.value = entry.id
  error.value = ''
  try {
    await dashboardApi(`${base()}/entries/${encodeURIComponent(entry.id)}`, { method: 'DELETE', validate: isRecord })
    await editor!.refresh()
  } catch (failure) {
    error.value = getErrorMessage(failure, t('cms.the_entry_could_not_be_removed'))
  } finally {
    removing.value = null
  }
}
</script>
