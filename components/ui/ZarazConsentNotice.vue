<template>
  <!-- Zaraz holds the choice in its consent cookie. Google consent defaults to granted;
       the banner offers the preferences dialog, where unchecking analytics denies it. -->
  <div
    :hidden="!preview"
    data-public-consent
    role="region"
    :aria-label="t('legal.analytics_notice_label')"
    class="consent-notice"
  >
    <div class="consent-banner">
      <button type="button" class="consent-close" :aria-label="t('cms.close')" data-consent-value="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
      <p class="consent-copy">
        {{ t('legal.analytics_notice') }}
        <a :href="privacyUrl">{{ t('legal.analytics_notice_link') }}</a>.
      </p>
      <button type="button" class="consent-button consent-edit" data-consent-edit>{{ t('legal.edit_preferences') }}</button>
    </div>
  </div>
  <dialog data-public-consent-preferences class="consent-dialog" aria-labelledby="consent-preferences-title">
    <div class="consent-dialog-header">
      <h2 id="consent-preferences-title">{{ t('legal.cookie_preferences') }}</h2>
      <button type="button" class="consent-close-inline" :aria-label="t('cms.close')" data-consent-dialog-close>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </div>
    <div class="consent-options">
      <label class="consent-option">
        <input type="checkbox" checked disabled>
        <span>
          <strong>{{ t('legal.consent_necessary') }} <span class="consent-muted">· {{ t('legal.consent_necessary_always_on') }}</span></strong>
          <span class="consent-muted">{{ t('legal.consent_necessary_description') }}</span>
        </span>
      </label>
      <label class="consent-option">
        <input type="checkbox" checked data-consent-analytics>
        <span>
          <strong>{{ t('legal.consent_analytics') }}</strong>
          <span class="consent-muted">{{ t('legal.consent_analytics_description') }}</span>
        </span>
      </label>
    </div>
    <div class="consent-dialog-footer">
      <a :href="privacyUrl">{{ t('legal.analytics_notice_link') }}</a>
      <button type="button" class="consent-button consent-save" data-consent-save>{{ t('legal.save_preferences') }}</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { localePath } from '~/utils/tenant-locale-path'
const { t, locale } = useI18n()
const siteUrl = useRuntimeConfig().public.siteUrl
const { platform_privacy_locales } = useTenantOrganization().organization
// Blawby's policy in this language where it is published, else its default-language address.
const privacyUrl = computed(() => new URL(platform_privacy_locales.includes(locale.value) ? localePath('/policies/privacy', locale.value) : '/policies/privacy', siteUrl).href)
const preview = import.meta.dev && useRoute().query.previewConsent === 'true'
</script>

<style scoped>
.consent-notice[hidden] { display: none; }
.consent-notice { --consent-bottom: min(var(--booking-bar-height, 0px), max(0px, calc(100dvh - 11rem))); position: fixed; inset: auto 0 var(--consent-bottom); z-index: 40; padding: 12px; display: flex; justify-content: center; pointer-events: none; }
.consent-banner { position: relative; display: flex; align-items: center; gap: 16px; width: 100%; max-width: 1024px; max-height: calc(100dvh - var(--consent-bottom) - 24px); overflow-y: auto; padding: 16px 56px 16px 20px; border: 1px solid var(--ui-border); border-radius: 16px; background: var(--ui-bg-elevated); color: var(--ui-text); box-shadow: 0 8px 32px #0003; font-size: 14px; pointer-events: auto; }
.consent-copy { flex: 1; min-width: 0; margin: 0; line-height: 1.5; }
.consent-notice a, .consent-dialog a { color: inherit; text-decoration: underline; text-underline-offset: 3px; }
.consent-button { flex-shrink: 0; min-height: 44px; padding: 8px 16px; border-radius: 8px; font: inherit; font-weight: 600; line-height: 1.5; cursor: pointer; }
.consent-edit { border: 1px solid var(--ui-border-accented); background: transparent; color: inherit; }
.consent-save { border: 0; background: var(--action); color: var(--action-foreground); }
.consent-close, .consent-close-inline { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: inherit; cursor: pointer; }
.consent-close { position: absolute; top: 8px; right: 8px; }
.consent-button:hover, .consent-close:hover, .consent-close-inline:hover { filter: brightness(.9); }
.consent-button:focus-visible, .consent-close:focus-visible, .consent-close-inline:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
.consent-dialog { width: min(520px, calc(100vw - 24px)); box-sizing: border-box; padding: 28px; border: 0; border-radius: 16px; background: var(--ui-bg-elevated); color: var(--ui-text); box-shadow: 0 16px 48px #0004; font-size: 14px; }
.consent-dialog[open] { display: flex; flex-direction: column; gap: 20px; }
.consent-dialog::backdrop { background: #16203373; }
.consent-dialog-header, .consent-dialog-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.consent-dialog h2 { margin: 0; font-size: 20px; font-weight: 600; }
.consent-options { display: flex; flex-direction: column; border: 1px solid var(--ui-border); border-radius: 12px; }
.consent-option { display: flex; gap: 14px; padding: 16px; cursor: pointer; }
.consent-option + .consent-option { border-top: 1px solid var(--ui-border); }
.consent-option input { flex-shrink: 0; width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--action); }
.consent-option > span { display: flex; flex-direction: column; gap: 4px; line-height: 1.5; }
.consent-muted { color: var(--ui-text-muted); font-weight: 400; }
@media (max-width: 640px) {
  .consent-banner { flex-direction: column; align-items: stretch; gap: 12px; padding: 16px; }
  .consent-copy { padding-right: 32px; }
  .consent-dialog { padding: 20px; }
}
</style>
