import { buildGoogleConsentPayload } from '../shared/zaraz-consent-mode'

export type AnnouncementAction = 'announcement_view' | 'announcement_cta_click'

/** DOM controls shared by the document-only pages and the hydrated app. */
export function installPublicDocumentControls(
  purpose: string,
  consentCookie: string,
  onAnnouncement: (action: AnnouncementAction) => void,
  followsNavigation = false,
) {
  const initialized = new WeakMap<HTMLElement, string>()
  const report = (error: unknown) => { globalThis.reportError(error) }

  function refresh() {
    const consent = document.querySelector<HTMLElement>('[data-public-consent]')
    if (consent && window.zaraz?.consent?.APIReady && cookieMissing()) consent.hidden = false
    for (const notice of document.querySelectorAll<HTMLElement>('[data-public-announcement]')) {
      const key = notice.dataset.publicAnnouncement!
      if (initialized.get(notice) === key) continue
      initialized.set(notice, key)
      let dismissed = false
      try { dismissed = localStorage.getItem(key) === '1' } catch (error) { report(error) }
      if (notice instanceof HTMLDialogElement) {
        if (dismissed) notice.close()
        else if (!notice.open) notice.showModal()
      } else notice.hidden = dismissed
      if (!dismissed) onAnnouncement('announcement_view')
    }
  }

  function cookieMissing() {
    return !document.cookie.split('; ').some(cookie => cookie.startsWith(`${consentCookie}=`))
  }

  function dismiss(notice: HTMLElement) {
    if (notice.dataset.dismissible === 'true') {
      try { localStorage.setItem(notice.dataset.publicAnnouncement!, '1') } catch (error) { report(error) }
    }
    if (notice instanceof HTMLDialogElement) notice.close()
    else notice.hidden = true
  }

  function syncGoogleConsent(accepted: boolean) {
    window.zaraz?.set?.('google_consent_update', buildGoogleConsentPayload(accepted))
  }

  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    const preferences = document.querySelector<HTMLDialogElement>('dialog[data-public-consent-preferences]')
    if (event.target.closest('[data-consent-edit]')) {
      if (!preferences) return
      const analytics = preferences.querySelector<HTMLInputElement>('[data-consent-analytics]')!
      analytics.checked = window.zaraz?.consent?.getAll?.()[purpose] !== false
      preferences.showModal()
      return
    }
    if (event.target.closest('[data-consent-dialog-close]')) {
      preferences?.close()
      return
    }
    const choice = event.target.closest<HTMLElement>('[data-consent-value], [data-consent-save]')
    if (choice) {
      const consent = window.zaraz?.consent
      if (!consent?.APIReady) return
      const accepted = choice.hasAttribute('data-consent-save')
        ? preferences!.querySelector<HTMLInputElement>('[data-consent-analytics]')!.checked
        : choice.dataset.consentValue === 'true'
      syncGoogleConsent(accepted)
      consent.set({ [purpose]: accepted })
      const notice = document.querySelector<HTMLElement>('[data-public-consent]')
      if (notice) notice.hidden = true
      preferences?.close()
      return
    }
    const notice = event.target.closest<HTMLElement>('[data-public-announcement]')
    if (!notice) return
    if (event.target.closest('[data-announcement-dismiss]') || (notice instanceof HTMLDialogElement && event.target === notice)) dismiss(notice)
    else if (event.target.closest('[data-announcement-link]')) onAnnouncement('announcement_cta_click')
  })

  document.addEventListener('cancel', (event) => {
    if (!(event.target instanceof HTMLDialogElement) || !event.target.hasAttribute('data-public-announcement')) return
    event.preventDefault()
    dismiss(event.target)
  }, true)
  document.addEventListener('zarazConsentAPIReady', refresh)
  document.addEventListener('zarazConsentChoicesUpdated', () => {
    const accepted = window.zaraz?.consent?.getAll?.()[purpose] === true
    syncGoogleConsent(accepted)
  })
  refresh()
  if (followsNavigation) {
    const selector = '[data-public-consent], [data-public-announcement]'
    new MutationObserver(changes => {
      if (changes.some(change => change.type === 'attributes' || Array.from(change.addedNodes).some(node =>
        node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) refresh()
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-public-announcement'] })
  }
}
