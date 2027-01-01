import React, { Suspense, lazy, useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { Checkbox, PageSheet } from '../FormControls'
import { FieldScroll } from '../KeyboardSpace'
import { EmptyPanel } from '../catalog/Chrome'
import type { AgreementScreen } from '../../../../shared/booking-agreement-screen'
import { agreementFieldValue } from '../../../../shared/agreements'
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
  if (!screen.sign) return <View style={{ padding: 16 }}><EmptyPanel title={words(screen)('agreement_nothing_to_sign')} detail={screen.labels.agreement_nothing_to_sign_detail} ink={ink} /></View>
  return <Sign host={host} screen={screen} agreement={screen.sign.agreement} defaultName={screen.sign.default_name} statusLine={screen.sign.status_line} download={screen.sign.download} ink={ink} />
}

function Sign({ host, screen, agreement, defaultName, statusLine, download, ink }: { host: DashboardProps['host']; screen: AgreementScreen; agreement: Agreement; defaultName: string; statusLine?: string; download?: NonNullable<AgreementScreen['sign']>['download']; ink: Ink }) {
  const say = useMessage()
  const t = useMemo(() => words(screen), [screen])
  const [name, setName] = useState(defaultName)
  const [initials, setInitials] = useState('')
  const [consent, setConsent] = useState(false)
  const [adopted, setAdopted] = useState<{ name: string; initials: string }>()
  const [dialog, setDialog] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const source = useMemo(() => ({ url: agreement.signed_url ?? agreement.url }), [agreement.signed_url, agreement.url])
  const day = (instant: Date | string) => dateTimeFormat(screen.locale, { calendar: 'gregory', month: 'short', day: 'numeric', year: 'numeric', timeZone: agreement.timezone }).format(new Date(instant))
  const signer = (key: string) => agreement.signers.find(entry => entry.key === key)
  const typed = name.trim()
  const needsInitials = agreement.fields.some(field => field.kind === 'initial' && field.signer_key === agreement.viewer_signer_key)
  const ready = consent && typed.length >= 2 && (!needsInitials || /\p{L}/u.test(initials.trim()))
  const fieldLabels = { signature: 'sign_here', date: 'date', name: 'lease_name_field', email: 'email', initial: 'lease_initials' } as const
  const shown = useCallback((detail: string) => { setLoading(false); setError(detail) }, [])
  const counted = useCallback(() => setLoading(false), [])
  const finish = async () => {
    if (!adopted) { setDialog(true); return }
    setSaving(true)
    setError('')
    try {
      await host.request(screen.endpoints.sign, 'POST', { typed_name: adopted.name, consent: true, document_id: agreement.document_id, ...(needsInitials && { initials: adopted.initials }) })
      await leave(host, screen.on_signed_to ?? screen.back_to)
    } catch (cause) {
      const deliveryFailed = (cause as { code?: unknown } | null)?.code === 'DELIVERY_INCOMPLETE'
      setError(say(cause, 'write', t(deliveryFailed ? 'lease_signature_delivery_failed' : 'signature_save_failed')))
    } finally { setSaving(false) }
  }
  const stamp = (field: Agreement['fields'][number]) => {
    const box = { position: 'absolute' as const, left: `${field.x * 100}%` as const, top: `${field.y * 100}%` as const, width: `${field.width * 100}%` as const, height: `${field.height * 100}%` as const, alignItems: 'center' as const, justifyContent: 'center' as const, borderWidth: 2, borderRadius: 4 }
    const key = `${field.signer_key}:${field.kind}:${field.x}:${field.y}`
    const entry = signer(field.signer_key)!
    const own = agreement.can_sign && field.signer_key === agreement.viewer_signer_key
    const filled = own ? adopted : entry.signed_at !== null
    const value = agreementFieldValue(field.kind, {
      ...entry,
      signature: own && adopted ? adopted.name : entry.signed_name,
      date: own && adopted ? day(new Date()) : entry.signed_at ? day(entry.signed_at) : undefined,
      initials: own && adopted ? adopted.initials : entry.initials,
    })
    const text = <Text numberOfLines={1} style={{ color: value ? paper.text : paper.accent,
      ...(field.kind === 'signature' && filled ? { ...SIGNATURE, fontSize: 18 } : { fontSize: 12, fontWeight: '600' }) }}>
      {value ?? (own ? t(fieldLabels[field.kind]) : entry.name)}
    </Text>
    const borderColor = filled ? paper.success_accent : own ? paper.accent : paper.field_border
    if (own) return <Pressable key={key} testID="field-stamp-box" accessibilityRole="button" onPress={() => setDialog(true)}
      style={{ ...box, borderColor, backgroundColor: paper.background }}>{text}</Pressable>
    return <View key={key} style={{ ...box, borderWidth: 1, borderColor }}>{text}</View>
  }

  return <View testID="agreement-review-sign-workspace" style={{ flex: 1, backgroundColor: ink.background }}>
    <View style={{ padding: 16, gap: 4, borderBottomWidth: 1, borderBottomColor: ink.border }}>
      <Text numberOfLines={1} style={{ color: ink.text, fontSize: 17, fontWeight: '700' }}>{agreement.can_sign ? t('review_sign_agreement', { agreement: agreement.label }) : agreement.label}</Text>
      <Text numberOfLines={1} style={{ color: ink.secondary, fontSize: 13 }}>{agreement.file_name}</Text>
      {agreement.can_sign ? <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
        <Text style={{ color: adopted ? ink.success_accent : ink.text, fontSize: 13, fontWeight: '600' }}>{adopted ? t('signature_adopted') : t('one_signature_required')}</Text>
        {!adopted ? <Pressable testID="next-signature-button" accessibilityRole="button" onPress={() => setDialog(true)}><Text style={{ color: ink.accent, fontWeight: '700' }}>{t('next_signature')}</Text></Pressable> : null}
      </View> : <Text style={{ color: ink.secondary, fontSize: 13 }}>{statusLine}</Text>}
    </View>
    {error && !dialog ? <View style={{ padding: 12 }}><Failure ink={ink} message={error} dismiss={() => setError('')} label={t('dismiss_error')} /></View> : null}
    <ScrollView style={{ flex: 1, backgroundColor: ink.border }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      {loading ? <View style={{ alignItems: 'center', gap: 12, paddingVertical: 48 }}><ActivityIndicator /><Text style={{ color: ink.secondary }}>{t('loading_document_review')}</Text></View> : null}
      <Suspense fallback={null}><PdfPages source={source} reportError={host.reportError} failureLabel={t('document_open_failed')} onCount={counted} onError={shown}
        overlay={agreement.signed_url ? undefined : page => agreement.fields.filter(field => field.page === page).map(stamp)} /></Suspense>
    </ScrollView>
    {agreement.can_sign ? <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: ink.border }}>
      <Text style={{ color: ink.secondary, fontSize: 14 }}>{adopted ? t('signature_placed_finish') : t('read_pages_then_sign')}</Text>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}><Button ink={ink} label={t('cancel')} disabled={saving} onPress={() => void host.openRoute({ to: screen.back_to, presentation: 'page', replace: true })} /></View>
        <View style={{ flex: 2 }}><Button ink={ink} primary testID="agreement-submit" label={t('finish_signing')} busy={saving} disabled={!adopted || loading || Boolean(error)} onPress={() => void finish()} /></View>
      </View>
    </View> : <View style={{ flexDirection: 'row', gap: 12, padding: 16 }}>
      <View style={{ flex: 1 }}><Button ink={ink} label={t('back')} onPress={() => void host.openRoute({ to: screen.back_to, presentation: 'page', replace: true })} /></View>
      {download ? <View style={{ flex: 2 }}><Button ink={ink} primary testID="agreement-download" label={download.label} to={download.url} onPress={() => void host.openRoute({ to: download.url, presentation: 'external' }).catch(cause => setError(say(cause)))} /></View> : null}
    </View>}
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
        {needsInitials ? <View style={{ gap: 6 }}>
          <Text style={{ color: ink.text, fontSize: 13, fontWeight: '700' }}>{t('lease_initials')}</Text>
          <TextInput testID="agreement-initials" accessibilityLabel={t('lease_initials')} value={initials} onChangeText={setInitials} maxLength={12}
            autoCapitalize="characters" editable={!saving} placeholder={t('lease_type_initials')} placeholderTextColor={ink.secondary}
            style={{ color: ink.text, borderWidth: 1, borderColor: ink.border, borderRadius: 12, padding: 12, fontSize: 15 }} />
        </View> : null}
        <View style={{ gap: 6 }}>
          <Text style={{ color: ink.text, fontSize: 13, fontWeight: '700' }}>{t('adopted_electronic_signature')}</Text>
          <View style={{ minHeight: 64, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: ink.border }}>
            <Text style={{ color: ink.text, fontSize: 26, ...SIGNATURE }}>{typed || t('your_name')}</Text>
          </View>
        </View>
        <View testID="agreement-consent" style={{ paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: ink.border }}>
          <Checkbox ink={ink} checked={consent} setChecked={setConsent} disabled={saving} label={t('electronic_signature_consent', { agreement: agreement.label })} />
        </View>
        {error ? <Failure ink={ink} message={error} /> : null}
        <Button ink={ink} primary label={t('adopt_sign')} disabled={!ready} onPress={() => { setAdopted({ name: typed, initials: initials.trim() }); setDialog(false) }} />
      </FieldScroll>
    </PageSheet>
  </View>
}
