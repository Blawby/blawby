<template>
  <span class="mb-2 flex items-center" aria-hidden="true">
    <TenantIcon v-for="star in 5" :key="star" name="star" solid class="size-5 shrink-0 text-yellow-400" />
  </span>
</template>
