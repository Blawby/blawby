<template>
  <!--
    A physical item's buy box, as Shopify's product form: one choice per option,
    what is in stock or made to order, the quantity, and Add to cart.
  -->
  <div class="space-y-6">
    <UFormField v-if="gift" :label="t('gift_vouchers.choose_location')">
      <USelect v-model="giftLocation" :items="giftLocations" class="w-full" />
    </UFormField>
    <fieldset v-for="(option, index) in product.options" :key="option.name" class="space-y-2">
      <!-- A swatched option names its chosen value beside it, as Dawn's "Color: Black". -->
      <legend class="text-sm text-muted">{{ option.name }}<template v-if="option.swatches && chosen[index]">: <span class="text-default">{{ chosen[index] }}</span></template></legend>
      <div class="flex flex-wrap gap-2">
        <template v-for="value in option.values" :key="value">
          <button
            v-if="option.swatches?.[value]" type="button"
            class="relative size-10 rounded-full ring-offset-2 ring-offset-[var(--ui-bg)] transition"
            :class="[chosen[index] === value ? 'ring-2 ring-[var(--site-action)]' : 'ring-1 ring-default hover:ring-[var(--site-action)]', unavailable(index, value) ? 'opacity-40' : undefined]"
            :style="{ background: swatchBackground(option.swatches[value]!) }"
            :aria-label="value" :title="value" :aria-pressed="chosen[index] === value"
            @click="choose(index, value)"
          ><span v-if="unavailable(index, value)" aria-hidden="true" class="absolute inset-0 m-auto h-px w-full rotate-45 bg-[var(--ui-text-muted)]" /></button>
          <button
            v-else type="button"
            class="rounded-full px-5 py-2 text-sm ring-1 transition"
            :class="[chosen[index] === value ? 'bg-[var(--site-action)] text-[var(--site-on-action,#fff)] ring-[var(--site-action)]' : 'ring-default text-default hover:ring-[var(--site-action)]', unavailable(index, value) ? 'line-through opacity-60' : undefined]"
            :aria-pressed="chosen[index] === value"
            @click="choose(index, value)"
          >{{ value }}</button>
        </template>
      </div>
    </fieldset>
    <fieldset v-if="namedChoices && sellable.length > 1" class="space-y-2">
      <legend class="sr-only">{{ t('shop.variant') }}</legend>
      <div class="flex flex-wrap gap-2">
        <button v-for="choice in sellable" :key="choice.id" type="button" class="rounded-full px-5 py-2 text-sm ring-1 transition"
          :class="variant?.id === choice.id ? 'bg-[var(--site-action)] text-[var(--site-on-action,#fff)]' : 'ring-default text-default hover:ring-[var(--site-action)]'"
          :aria-pressed="variant?.id === choice.id" @click="chooseVariant(choice.id)">{{ choice.name }}</button>
      </div>
    </fieldset>
    <p v-if="stockLine" class="text-sm text-muted">{{ stockLine }}</p>
    <div class="space-y-2">
      <label class="block text-sm text-muted" :for="quantityId">{{ t('shop.quantity') }}</label>
      <UInputNumber :id="quantityId" v-model="quantity" :min="1" :max="Math.max(maxQuantity, 1)" :focus-on-change="false" class="w-40 shrink-0" />
    </div>
    <form v-if="gift" class="space-y-4" @submit.prevent="buyGift">
      <UFormField :label="t('forms.name')" required><UInput v-model="buyerName" autocomplete="name" required class="w-full" /></UFormField>
      <UFormField :label="t('forms.email')" required><UInput v-model="buyerEmail" autocomplete="email" type="email" required class="w-full" /></UFormField>
      <UFormField :label="t('gift_vouchers.recipient_email')" required><UInput v-model="recipientEmail" type="email" required class="w-full" /></UFormField>
      <UFormField :label="t('gift_vouchers.gift_message')"><UTextarea v-model="giftMessage" :maxlength="1000" :rows="3" class="w-full" /></UFormField>
      <p v-if="giftTotal !== null" class="text-sm font-semibold">{{ t('shop.total') }} {{ giftTotal }}</p>
      <p v-if="giftError" role="alert" class="text-sm text-error">{{ giftError }}</p>
      <TenantButton type="submit" block :loading="giftPending" :disabled="!giftLocation || !giftPrice || soldOut || giftPending">{{ t('gift_vouchers.buy') }}</TenantButton>
    </form>
    <div v-else class="space-y-3">
      <TenantButton block variant="outline" :disabled="!variant || soldOut || maxQuantity === 0 || differentLocation" @click="addToCart">{{ soldOut ? t('shop.sold_out') : t('shop.add_to_cart') }}</TenantButton>
      <TenantButton v-if="!soldOut" block :disabled="!variant || maxQuantity === 0 || differentLocation" @click="buyNow">{{ t('shop.buy_now') }}</TenantButton>
    </div>
    <p v-if="differentLocation" role="status" class="text-sm text-muted">{{ t('shop.one_pickup_location') }}</p>
    <p v-if="added || differentLocation" class="text-sm text-default">
      <NuxtLink :to="localePath('/cart')" class="underline">{{ t('shop.cart') }} ({{ cart.count.value }}) · {{ t('shop.checkout') }} →</NuxtLink>
    </p>
  </div>
</template>

<script setup lang="ts">
import type { PublicProduct } from '~/server/types/products'
import { purchasableQuantity, swatchBackground } from '~/shared/goods'
import { formatMinorAmount, selectPrice } from '~/shared/prices'
import type { PublicProductLocation } from '~/server/utils/public-products'
import { isRecord, publicApiMutation } from '~/utils/api-clients'
import { getErrorMessage } from '~/utils/errors'
import type { CurrencyCode } from '~/shared/currencies'

const props = defineProps<{ product: PublicProduct; locationId: string | null; currency: CurrencyCode; locations?: PublicProductLocation[] }>()
const emit = defineEmits<{ variant: [variantId: string | null] }>()
const { t, localePath, locale } = useI18n()
const cart = useCart(useTenantOrganization().organization.id)
const quantityId = useId()
const gift = computed(() => props.product.details.gift_voucher === true)
const giftLocation = ref<string>()
const buyerName = ref('')
const buyerEmail = ref('')
const recipientEmail = ref('')
const giftMessage = ref('')
const giftPending = ref(false)
const giftError = ref('')
let giftFingerprint = ''
let giftRequestKey = ''
const stockAt = (current: PublicProduct['variants'][number], id: string) => current.inventory_levels.find(level => level.location_id === id)?.available ?? 0

const dish = computed(() => props.product.kind === 'dish')
const namedChoices = computed(() => dish.value && !props.product.options.length)
const sellable = computed(() => props.product.variants.filter(variant => variant.active && (!dish.value
  || selectPrice(variant.prices, { currency: props.currency, location_id: props.locationId }))))
// The chosen variant is in the address, as Shopify's ?variant= is, so a shared link opens on it.
const route = useRoute()
const linked = sellable.value.find(entry => entry.id === route.query.variant)
const chosen = ref<string[]>((linked ?? sellable.value[0])?.option_values.slice() ?? [])
const variant = computed(() => props.product.options.length
  ? sellable.value.find(entry => JSON.stringify(entry.option_values) === JSON.stringify(chosen.value)) ?? null
  : sellable.value.find(entry => entry.id === route.query.variant) ?? sellable.value[0] ?? null)
const giftLocations = computed(() => (props.locations ?? []).filter(place => props.product.locations.some(binding =>
  binding.active && binding.published && binding.location_id === place.id)).map(place => {
  const current = variant.value
  const outOfStock = current?.inventory_tracked === true && stockAt(current, place.id) < 1
  const price = current && selectPrice(current.prices, { currency: props.currency, location_id: place.id })
  return { value: place.id, label: outOfStock ? `${place.title} · ${t('shop.sold_out')}` : place.title,
    disabled: !price || price.unit_amount <= 0 || outOfStock }
}))
watch(giftLocations, places => {
  if (giftLocation.value && !places.some(place => place.value === giftLocation.value && !place.disabled)) giftLocation.value = undefined
  if (!giftLocation.value) giftLocation.value = places.find(place => !place.disabled && (place.value === props.locationId || places.length === 1))?.value
}, { immediate: true })
const giftPrice = computed(() => variant.value && giftLocation.value ? selectPrice(variant.value.prices, { currency: props.currency, location_id: giftLocation.value }) : null)
const giftTotal = computed(() => giftPrice.value ? formatMinorAmount(giftPrice.value.unit_amount * quantity.value, props.currency, locale.value) : null)
watch(variant, value => emit('variant', value?.id ?? null), { immediate: true })
function choose(index: number, value: string) {
  const next = chosen.value.slice()
  next[index] = value
  chosen.value = next
  if (variant.value) chooseVariant(variant.value.id)
}
function chooseVariant(id: string) {
  void navigateTo({ query: { ...route.query, variant: id } }, { replace: true })
}

// An order is sent from one location, so the most one order can take is the stock at the best-stocked location offering the item (or the one this page is for).
const available = computed(() => {
  const current = variant.value
  if (!current?.inventory_tracked) return null
  if (gift.value) return giftLocation.value ? stockAt(current, giftLocation.value) : null
  const offering = new Set(props.product.locations.filter(entry => entry.active).map(entry => entry.location_id))
  return Math.max(0, ...current.inventory_levels.filter(level => offering.has(level.location_id) && (props.locationId === null || level.location_id === props.locationId)).map(level => level.available))
})
/** A value is struck through, as Shopify strikes it, when choosing it with the other choices kept gives no variant that can be bought. */
function unavailable(index: number, value: string): boolean {
  const wanted = chosen.value.map((current, position) => position === index ? value : current)
  const match = sellable.value.find(entry => JSON.stringify(entry.option_values) === JSON.stringify(wanted))
  if (!match) return true
  if (!match.inventory_tracked || match.inventory_policy === 'continue') return false
  const offering = new Set(props.product.locations.filter(entry => entry.active).map(entry => entry.location_id))
  return !match.inventory_levels.some(level => offering.has(level.location_id) && (props.locationId === null || level.location_id === props.locationId) && level.available > 0)
}
const limit = computed(() => variant.value ? gift.value && available.value === null ? null : purchasableQuantity({ inventory_tracked: variant.value.inventory_tracked, inventory_policy: gift.value ? 'deny' : variant.value.inventory_policy, available: available.value }) : 0)
const soldOut = computed(() => limit.value === 0)
// What is already in the cart counts against the stock.
const inCart = computed(() => cart.lines.value.find(line => line.product_variant_id === variant.value?.id)?.quantity ?? 0)
const maxQuantity = computed(() => Math.max(Math.min(limit.value ?? 99, 99) - (gift.value ? 0 : inCart.value), 0))
const quantity = ref(1)
watch(maxQuantity, max => { if (quantity.value > max) quantity.value = Math.max(max, 1) })

const stockLine = computed(() => {
  const current = variant.value
  if (gift.value) return t('gift_vouchers.email_delivery')
  if (!current) return ''
  const days = (value: number | null) => value === null || dish.value ? null : t('shop.ships_in', { days: value })
  // Asking for more than is on hand of a make-to-order item: the rest is made, and the order ships on the make-to-order time.
  if (available.value !== null && available.value > 0 && current.inventory_policy === 'continue' && quantity.value > available.value) {
    return [t('shop.partly_made_to_order', { stock: available.value, made: quantity.value - available.value }), days(props.product.made_to_order_days)].filter(Boolean).join(' · ')
  }
  if (available.value !== null && available.value > 0) return [t('shop.in_stock', { count: available.value }), days(props.product.processing_days)].filter(Boolean).join(' · ')
  if (current.inventory_tracked && current.inventory_policy === 'continue') return [t('shop.made_to_order'), days(props.product.made_to_order_days)].filter(Boolean).join(' · ')
  if (current.inventory_tracked) return t('shop.sold_out')
  return days(props.product.processing_days) ?? ''
})

const added = ref(false)
const differentLocation = computed(() => Boolean(dish.value && cart.locationId.value && cart.locationId.value !== props.locationId))
function addToCart() {
  if (!variant.value || soldOut.value || maxQuantity.value === 0) return
  added.value = cart.add(variant.value.id, quantity.value, dish.value ? props.locationId! : undefined)
}
// Shopify's "Buy it now": this item, straight to checkout.
async function buyNow() {
  addToCart()
  if (added.value) await navigateTo(localePath('/cart'))
}

async function buyGift() {
  if (!variant.value || !giftLocation.value || !giftPrice.value || giftPending.value) return
  giftPending.value = true
  giftError.value = ''
  try {
    const lines = [{ product_variant_id: variant.value.id, quantity: quantity.value }]
    const delivery = { method: 'email', location_id: giftLocation.value }
    const quote = await publicApiMutation('/api/public/orders/quote', {
      method: 'POST', body: { lines, delivery },
      validate: (value): value is { quote_revision: string; subtotal: number } => isRecord(value)
        && typeof value.quote_revision === 'string' && typeof value.subtotal === 'number',
    })
    const selected = lines[0]!
    if (!giftPrice.value || selected.product_variant_id !== variant.value?.id || delivery.location_id !== giftLocation.value
        || selected.quantity !== quantity.value || quote.subtotal !== giftPrice.value.unit_amount * quantity.value) throw new Error(t('shop.review_changed'))
    const purchase = {
      lines, delivery, quote_revision: quote.quote_revision, guest_name: buyerName.value, guest_email: buyerEmail.value,
      recipient_email: recipientEmail.value, gift_message: giftMessage.value,
    }
    const fingerprint = JSON.stringify(purchase)
    if (fingerprint !== giftFingerprint) {
      giftRequestKey = crypto.randomUUID()
      giftFingerprint = fingerprint
    }
    const checkout = await publicApiMutation('/api/public/orders', {
      method: 'POST', body: { ...purchase, idempotency_key: giftRequestKey },
      validate: (value): value is { pay_path: string; purchase_claim: string } => isRecord(value)
        && typeof value.pay_path === 'string' && value.pay_path.startsWith('/pay/') && typeof value.purchase_claim === 'string',
    })
    await navigateTo({ path: checkout.pay_path, hash: `#${checkout.purchase_claim}` })
  } catch (error) {
    giftError.value = getErrorMessage(error, t('shop.checkout'))
  } finally {
    giftPending.value = false
  }
}
</script>
