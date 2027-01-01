import React, { Suspense, lazy, useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { PageSheet } from '../FormControls'
import { FieldScroll } from '../KeyboardSpace'
import { EmptyPanel } from '../catalog/Chrome'
import type { AgreementScreen } from '../../../../shared/booking-agreement-screen'
import { dateTimeFormat } from '../../../../utils/timezone'
import type { DashboardProps } from '../host'
import { leave, useAgreementScreen, useInk, useMessage, words } from './common'
import { Button, Failure, paper, type Ink } from './ui'

// pdf.js is large: it is read when a PDF is first shown, not with the dashboard.
const PdfPages = lazy(() => import('./PdfPages').then(module => ({ default: module.PdfPages })))

type Agreement = NonNullable<AgreementScreen['sign']>['agreement']
const SIGNATURE = { fontFamily: 'Times New Roman', fontStyle: 'italic' } as const

/** A signer reviewing the document, adopting their signature and finishing: the pages with the viewer's fields stamped. */
export function AgreementSignScreen({ host, documentPath, colorScheme, initialDocument, served }: DashboardProps) {
  const ink = useInk(colorScheme)
  const { screen, failure } = useAgreementScreen(host, documentPath, 'sign', { initialDocument, served })
  if (failure) return <View style={{ flex: 1, padding: 16, backgroundColor: ink.background }}><Failure ink={ink} message={failure} /></View>
  if (!screen) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}><ActivityIndicator /></View>
  if (!screen.sign) return <NothingToSign host={host} screen={screen} ink={ink} />
  return <Sign host={host} screen={screen} agreement={screen.sign.agreement} defaultName={screen.sign.default_name} ink={ink} />
}

/** A signer whose turn has not come, or who has signed, still reads the document. */
function NothingToSign({ host, screen, ink }: { host: DashboardProps['host']; screen: AgreementScreen; ink: Ink }) {
  const say = useMessage()
  const t = words(screen)
  const [error, setError] = useState('')
  const url = screen.document_url
  return <View style={{ padding: 16, gap: 12 }}>
    <EmptyPanel title={t('agreement_nothing_to_sign')} ink={ink} />
    {error ? <Failure ink={ink} message={error} /> : null}
    {url ? <Button ink={ink} label={t('review_pdf')} onPress={() => void host.openRoute({ to: url, presentation: 'external' }).catch(cause => setError(say(cause)))} /> : null}
  </View>
}

function Sign({ host, screen, agreement, defaultName, ink }: { host: DashboardProps['host']; screen: AgreementScreen; agreement: Agreement; defaultName: string; ink: Ink }) {
  const say = useMessage()
  const t = useMemo(() => words(screen), [screen])
  const [name, setName] = useState(defaultName)
  const [consent, setConsent] = useState(false)
  const [adopted, setAdopted] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const source = useMemo(() => ({ url: agreement.url }), [agreement.url])
  const day = (instant: Date | string) => dateTimeFormat(screen.locale, { calendar: 'gregory', month: 'short', day: 'numeric', year: 'numeric', timeZone: agreement.timezone }).format(new Date(instant))
  const signer = (key: string) => agreement.signers.find(entry => entry.key === key)
  const typed = name.trim()
  const ready = consent && typed.length >= 2
  const shown = useCallback((detail: string) => { setLoading(false); setError(detail) }, [])
  const counted = useCallback(() => setLoading(false), [])
  const finish = async () => {
    if (!adopted) { setDialog(true); return }
    setSaving(true)
    setError('')
    try {
      await host.request(screen.endpoints.sign, 'POST', { typed_name: typed, consent, document_id: agreement.document_id })
      await leave(host, screen.back_to)
    } catch (cause) { setError(`${t('signature_save_failed')} ${say(cause)}`) } finally { setSaving(false) }
  }
  const stamp = (field: Agreement['fields'][number]) => {
    const box = { position: 'absolute' as const, left: `${field.x * 100}%` as const, top: `${field.y * 100}%` as const, width: `${field.width * 100}%` as const, height: `${field.height * 100}%` as const, alignItems: 'center' as const, justifyContent: 'center' as const, borderWidth: 2, borderRadius: 4 }
    const key = `${field.signer_key}:${field.kind}:${field.x}:${field.y}`
    if (field.signer_key === agreement.viewer_signer_key) {
      return <Pressable key={key} testID="field-stamp-box" accessibilityRole="button" onPress={() => setDialog(true)}
        style={{ ...box, borderColor: adopted ? paper.success_accent : paper.accent, backgroundColor: paper.background }}>
        {adopted ? <Text numberOfLines={1} style={{ color: paper.text, fontSize: 18, ...(field.kind === 'signature' ? SIGNATURE : { fontWeight: '600', fontSize: 12 }) }}>{field.kind === 'signature' ? typed : day(new Date())}</Text>
          : <Text style={{ color: paper.accent, fontSize: 12, fontWeight: '700' }}>{field.kind === 'signature' ? t('sign_here') : t('date')}</Text>}
      </Pressable>
    }
    const other = signer(field.signer_key)
    return <View key={key} style={{ ...box, borderWidth: 1, borderColor: other?.signed_at ? paper.success_accent : paper.field_border }}>
      {other?.signed_at ? <Text numberOfLines={1} style={{ color: paper.text, ...(field.kind === 'signature' ? { ...SIGNATURE, fontSize: 18 } : { fontSize: 12, fontWeight: '600' }) }}>{field.kind === 'signature' ? other.signed_name ?? '' : day(other.signed_at)}</Text>
        : <Text numberOfLines={1} style={{ color: paper.secondary, fontSize: 10 }}>{other?.name ?? t('signer')}</Text>}
    </View>
  }
  return <View testID="agreement-review-sign-workspace" style={{ flex: 1, backgroundColor: ink.background }}>
    <View style={{ padding: 16, gap: 4, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <Text numberOfLines={1} style={{ color: ink.text, fontSize: 17, fontWeight: '700' }}>{t('review_sign_agreement', { agreement: agreement.label })}</Text>
      <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 13 }}>{agreement.file_name}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
        <Text style={{ color: adopted ? ink.success_accent : ink.text, fontSize: 13, fontWeight: '600' }}>{adopted ? t('signature_adopted') : t('one_signature_required')}</Text>
        {!adopted ? <Pressable testID="next-signature-button" accessibilityRole="button" onPress={() => setDialog(true)}><Text style={{ color: ink.accent, fontWeight: '700' }}>{t('next_signature')}</Text></Pressable> : null}
      </View>
    </View>
    {error && !dialog ? <View style={{ padding: 12 }}><Failure ink={ink} message={error} dismiss={() => setError('')} label={t('dismiss_error')} /></View> : null}
    <ScrollView style={{ flex: 1, backgroundColor: ink.border }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      {loading ? <View style={{ alignItems: 'center', gap: 12, paddingVertical: 48 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{t('loading_document_review')}</Text></View> : null}
      <Suspense fallback={null}><PdfPages source={source} reportError={host.reportError} failureLabel={t('document_open_failed')} onCount={counted} onError={shown}
        overlay={page => agreement.fields.filter(field => field.page === page).map(stamp)} /></Suspense>
    </ScrollView>
    <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: ink.border }}>
      <Text style={{ color: ink.secondary, fontSize: 14 }}>{adopted ? t('signature_placed_finish') : t('read_pages_then_sign')}</Text>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}><Button ink={ink} label={t('cancel')} disabled={saving} onPress={() => void host.openRoute({ to: screen.back_to, presentation: 'page', replace: true })} /></View>
        <View style={{ flex: 2 }}><Button ink={ink} primary testID="agreement-submit" label={t('finish_signing')} busy={saving} disabled={!adopted} onPress={() => void finish()} /></View>
      </View>
    </View>
    <PageSheet visible={dialog} title={t('sign_agreement', { agreement: agreement.label })} ink={ink} close={() => setDialog(false)}>
      <FieldScroll testID="signature-adoption-dialog" style={{ flex: 1, backgroundColor: ink.background }} contentContainerStyle={{ padding: 16, gap: 16, maxWidth: 480, width: '100%', alignSelf: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
          <View style={{ flex: 1 }}>
            <Text numberOfLines={1} style={{ color: ink.text, fontSize: 13, fontWeight: '700' }}>{agreement.file_name}</Text>
            <Text style={{ color: ink.secondary, fontSize: 12 }}>{t('prepared_for_booking')}</Text>
          </View>
          <Pressable accessibilityRole="link" onPress={() => void host.openRoute({ to: agreement.url, presentation: 'external' }).catch(cause => setError(say(cause)))}><Text style={{ color: ink.text, fontSize: 13, fontWeight: '600', textDecorationLine: 'underline' }}>{t('review_pdf')}</Text></Pressable>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={{ color: ink.text, fontSize: 13, fontWeight: '700' }}>{t('full_legal_name')}</Text>
          <TextInput testID="agreement-name" value={name} onChangeText={setName} editable={!saving} maxLength={120} autoComplete="name" placeholder={t('type_full_name')} placeholderTextColor={ink.secondary}
            style={{ color: ink.text, borderWidth: 1, borderColor: ink.border, borderRadius: 12, padding: 12, fontSize: 15 }} />
        </View>
        <View style={{ gap: 6 }}>
          <Text style={{ color: ink.text, fontSize: 13, fontWeight: '700' }}>{t('adopted_electronic_signature')}</Text>
          <View style={{ minHeight: 64, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: ink.border }}>
            <Text style={{ color: ink.text, fontSize: 26, ...SIGNATURE }}>{typed || t('your_name')}</Text>
          </View>
        </View>
        <Pressable testID="agreement-consent" accessibilityRole="checkbox" accessibilityState={{ checked: consent }} onPress={() => setConsent(!consent)}
          style={{ flexDirection: 'row', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
          <View style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: ink.text, backgroundColor: consent ? ink.text : 'transparent' }} />
          <Text style={{ flex: 1, color: ink.secondary, fontSize: 13 }}>{t('electronic_signature_consent', { agreement: agreement.label })}</Text>
        </Pressable>
        {error ? <Failure ink={ink} message={error} /> : null}
        <Button ink={ink} primary label={t('adopt_sign')} disabled={!ready} onPress={() => { setAdopted(true); setDialog(false) }} />
      </FieldScroll>
    </PageSheet>
  </View>
}
