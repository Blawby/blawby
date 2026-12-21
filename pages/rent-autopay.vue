<template>
  <UCard>
    <h1 class="text-xl font-semibold">{{ submitted ? 'Payment method submitted' : 'Automatic rent setup' }}</h1>
    <p class="mt-2 text-muted">{{ submitted ? 'The host can confirm your automatic payments once Stripe finishes setup.' : 'If you still want to set up automatic payments, reopen the link from your host.' }}</p>
  </UCard>
</template>

<script setup lang="ts">
definePageMeta({ layout: 'access', auth: false })
const route = useRoute()
const submitted = computed(() => route.query.status === 'submitted')
useSeoMeta({ title: 'Automatic rent payments | Blawby', robots: 'noindex, nofollow' })
</script>
