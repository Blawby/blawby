<template>
  <DashboardLeafPanel id="account-appearance" :title="$t('cms.appearance')" :disabled="account.saveDisabled.value" @cancel="account.revert" @save="account.save">
    <URadioGroup v-model="account.themeInput.value" :legend="$t('cms.theme')" :items="account.themeOptions" value-key="value" variant="card" />
  </DashboardLeafPanel>
</template>

<script setup lang="ts">
import { accountEditorKey } from '~/components/dashboard/AccountProfilePage.vue'

definePageMeta({ layout: 'dashboard' })

const account = inject(accountEditorKey)!
</script>
