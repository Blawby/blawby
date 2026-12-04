<template>
  <DashboardLeafPanel
    id="organization-currency"
    :title="$t('cms.choose_a_currency')"
    :saving="editor.saving.value"
    :disabled="editor.saveDisabled.value"
    :error="editor.editorError.value ?? ''"
    @cancel="editor.revert"
    @save="editor.save"
  >
    <div class="w-full py-2">
      <div
        class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-5"
        role="radiogroup"
        :aria-label="$t('cms.choose_a_currency')"
      >
        <button
          v-for="currency in AIRBNB_CURRENCIES"
          :key="currency.code"
          type="button"
          role="radio"
          :aria-checked="editor.form.default_currency === currency.code"
          :data-testid="`currency-option-${currency.code}`"
          class="text-left transition cursor-pointer select-none"
          :class="editor.form.default_currency === currency.code
            ? 'border border-neutral-900 dark:border-white rounded-xl p-3 -m-3 bg-neutral-50/50 dark:bg-neutral-800/30'
            : 'p-3 -m-3 rounded-xl hover:bg-neutral-50 dark:hover:bg-neutral-800/40'"
          @click="selectCurrency(currency.code)"
        >
          <div class="text-base text-highlighted">
            {{ currency.name }}
          </div>
          <div class="text-sm text-muted mt-0.5">
            {{ currency.label }}
          </div>
        </button>
      </div>

      <UAlert
        v-if="editor.validationMessage.value"
        class="mt-8"
        color="error"
        variant="soft"
        :description="editor.validationMessage.value"
      />
    </div>
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import type { CurrencyCode } from '~/shared/currencies'
import { organizationSettingsEditorKey } from '~/lib/components/workspace/settings/OrganizationSettingsPage.vue'
const { t } = useI18n()


definePageMeta({ layout: 'dashboard' })

const editor = inject(organizationSettingsEditorKey)!

interface AirbnbCurrencyItem {
  code: CurrencyCode
  name: string
  label: string
}

const AIRBNB_CURRENCIES: readonly AirbnbCurrencyItem[] = [
  { code: 'USD', name: 'United States dollar', get label() { return t('cms.usd') } },
  { code: 'AUD', name: 'Australian dollar', get label() { return t('cms.aud') } },
  { code: 'BRL', name: 'Brazilian real', get label() { return t('cms.brl_r') } },
  { code: 'BGN', name: 'Bulgarian lev', get label() { return t('cms.bgn') } },
  { code: 'CAD', name: 'Canadian dollar', get label() { return t('cms.cad') } },
  { code: 'CLP', name: 'Chilean peso', get label() { return t('cms.clp') } },
  { code: 'CNY', name: 'Chinese yuan', get label() { return t('cms.cny') } },
  { code: 'COP', name: 'Colombian peso', get label() { return t('cms.cop') } },
  { code: 'CRC', name: 'Costa Rican colon', get label() { return t('cms.crc') } },
  { code: 'CZK', name: 'Czech koruna', get label() { return t('cms.czk_k') } },
  { code: 'DKK', name: 'Danish krone', get label() { return t('cms.dkk_kr') } },
  { code: 'EGP', name: 'Egyptian pound', get label() { return t('cms.egp') } },
  { code: 'AED', name: 'Emirati dirham', get label() { return t('cms.aed') } },
  { code: 'EUR', name: 'Euro', get label() { return t('cms.eur') } },
  { code: 'GHS', name: 'Ghanaian cedi', get label() { return t('cms.ghs_gh') } },
  { code: 'HKD', name: 'Hong Kong dollar', get label() { return t('cms.hkd') } },
  { code: 'HUF', name: 'Hungarian forint', get label() { return t('cms.huf_ft') } },
  { code: 'INR', name: 'Indian rupee', get label() { return t('cms.inr') } },
  { code: 'IDR', name: 'Indonesian rupiah', get label() { return t('cms.idr_rp') } },
  { code: 'ILS', name: 'Israeli new shekel', get label() { return t('cms.ils') } },
  { code: 'JPY', name: 'Japanese yen', get label() { return t('cms.jpy') } },
  { code: 'KZT', name: 'Kazakhstani tenge', get label() { return t('cms.kzt') } },
  { code: 'KES', name: 'Kenyan shilling', get label() { return t('cms.kes_ksh') } },
  { code: 'MYR', name: 'Malaysian ringgit', get label() { return t('cms.myr_rm') } },
  { code: 'MXN', name: 'Mexican peso', get label() { return t('cms.mxn') } },
  { code: 'MAD', name: 'Moroccan dirham', get label() { return t('cms.mad') } },
  { code: 'TWD', name: 'New Taiwan dollar', get label() { return t('cms.twd') } },
  { code: 'NZD', name: 'New Zealand dollar', get label() { return t('cms.nzd') } },
  { code: 'NOK', name: 'Norwegian krone', get label() { return t('cms.nok_kr') } },
  { code: 'PEN', name: 'Peruvian sol', get label() { return t('cms.pen_s') } },
  { code: 'PHP', name: 'Philippine peso', get label() { return t('cms.php') } },
  { code: 'PLN', name: 'Polish zloty', get label() { return t('cms.pln_z') } },
  { code: 'GBP', name: 'Pound sterling', get label() { return t('cms.gbp') } },
  { code: 'QAR', name: 'Qatari riyal', get label() { return t('cms.qar') } },
  { code: 'RON', name: 'Romanian leu', get label() { return t('cms.ron_lei') } },
  { code: 'SAR', name: 'Saudi Arabian riyal', get label() { return t('cms.sar_sr') } },
  { code: 'SGD', name: 'Singapore dollar', get label() { return t('cms.sgd') } },
  { code: 'ZAR', name: 'South African rand', get label() { return t('cms.zar_r') } },
  { code: 'KRW', name: 'South Korean won', get label() { return t('cms.krw') } },
  { code: 'SEK', name: 'Swedish krona', get label() { return t('cms.sek_kr') } },
  { code: 'CHF', name: 'Swiss franc', get label() { return t('cms.chf') } },
  { code: 'THB', name: 'Thai baht', get label() { return t('cms.thb') } },
  { code: 'TRY', name: 'Turkish lira', get label() { return t('cms.try') } },
  { code: 'UGX', name: 'Ugandan shilling', get label() { return t('cms.ugx_ush') } },
  { code: 'UAH', name: 'Ukrainian hryvnia', get label() { return t('cms.uah') } },
  { code: 'UYU', name: 'Uruguayan peso', get label() { return t('cms.uyu_u') } },
  { code: 'VND', name: 'Vietnamese dong', get label() { return t('cms.vnd') } },
]

function selectCurrency(code: CurrencyCode) {
  editor.form.default_currency = code
}
</script>