<template>
  <NuxtLayout :name="site.layout">
    <main class="tenant-container py-12 sm:py-20">
      <section class="mx-auto max-w-xl space-y-6">
        <h1 class="tenant-display text-3xl text-default sm:text-5xl">{{ voucher?.title ?? t('gift_vouchers.singular') }}</h1>
        <div v-if="voucher" class="space-y-5">
          <p class="text-muted">{{ voucher.location_title }}</p>
          <p v-if="voucher.eligible_product_title" class="text-lg font-medium">{{ voucher.eligible_product_title }}</p>
          <dl class="space-y-3 border-y border-default py-4">
            <div class="flex justify-between gap-4">
              <dt>{{ t('gift_vouchers.available_balance') }}</dt>
              <dd class="font-semibold">{{ money }}</dd>
            </div>
          </dl>
          <TenantButton v-if="voucher.balance > 0" :to="localePath(destination)">{{ t('gift_vouchers.redeem') }}</TenantButton>
        </div>
        <form v-else class="space-y-4" @submit.prevent="readVoucher">
          <UFormField :label="t('gift_vouchers.code')"><UInput v-model="code" maxlength="40" autocomplete="off" required class="w-full" /></UFormField>
          <TenantButton type="submit" :loading="pending" :disabled="pending">{{ t('gift_vouchers.view') }}</TenantButton>
        </form>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
      </section>
    </main>
  </NuxtLayout>
</template>

<script setup lang="ts">
import { formatMinorAmount } from '~/shared/prices'
import { getErrorMessage } from '~/utils/errors'
import type { PublicGiftVoucher } from '~/composables/useGiftVoucher'

definePageMeta({ layout: false })
const { site } = useTenantOrganization().organization
const route = useRoute()
const router = useRouter()
const { t, locale, localePath } = useI18n()
const { code, lookup } = useGiftVoucher()
const voucher = ref<PublicGiftVoucher>()
const pending = ref(false)
const error = ref('')
const money = computed(() => voucher.value ? formatMinorAmount(voucher.value.balance, voucher.value.currency, locale.value) : '')
const destination = computed(() => voucher.value?.redemption_path ?? '/')
async function readVoucher() {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    voucher.value = await lookup(code.value)
  } catch (cause) {
    error.value = getErrorMessage(cause, t('gift_vouchers.unavailable'))
  } finally {
    pending.value = false
  }
}
onMounted(() => {
  if (route.hash) {
    code.value = route.hash.slice(1)
    // The code leaves the address once read, so no analytics event on this page can report it.
    void router.replace({ path: route.path, query: route.query })
  }
  if (code.value) void readVoucher()
})
useSocialMetadata(() => ({ path: localePath('/gift-vouchers'), title: t('gift_vouchers.singular'), description: '', socialImage: null, discoverability: 'private' }))
</script>
