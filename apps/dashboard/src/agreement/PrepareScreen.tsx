import React, { Suspense, lazy, useCallback, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, PanResponder, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Text } from '../Typography'
import type { AgreementPlacedField, AgreementScreen } from '../../../../shared/booking-agreement-screen'
import type { DashboardProps, PickedPdf } from '../host'
import { bytesFromBase64 } from './pdf'
import { leave, useAgreementScreen, useInk, useMessage, words } from './common'
import { Button, Card, Failure, paper, type Ink } from './ui'
import { Checkbox, PageSheet, TextField } from '../FormControls'
import { FieldScroll } from '../KeyboardSpace'
import { Said } from '../catalog/ink'
import { AGREEMENT_FIELD_KINDS } from '../../../../shared/agreements'
import { LeaseRequestSheet, type LeaseRequest } from './LeaseRequestSheet'
import { isEmailAddress } from '../../../../shared/email-address'
import { isProtectedPdf } from '../../../../shared/pdf'

// pdf.js is large: it is read when a PDF is first shown, not with the dashboard.
const PdfPages = lazy(() => import('./PdfPages').then(module => ({ default: module.PdfPages })))

export type Signer = NonNullable<AgreementScreen['prepare']>['signers'][number]
type Field = AgreementPlacedField & { id: number }
const FIELD_LABEL = { signature: 'signature', date: 'date', name: 'lease_name_field', email: 'email', initial: 'lease_initials' } as const

/** A booking's document being prepared for signing, or a signed copy being added: the checklist and the full-screen workspace for marking where everyone signs. */
export function AgreementPrepareScreen({ host, documentPath, colorScheme }: DashboardProps) {
  const ink = useInk(colorScheme)
  const { screen, failure } = useAgreementScreen(host, documentPath, 'prepare')
  if (failure) return <View style={{ flex: 1, padding: 16, backgroundColor: ink.background }}><Failure ink={ink} message={failure} /></View>
  if (!screen?.prepare) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.background }}><ActivityIndicator /></View>
  return screen.intent === 'store' ? <StoreCopy host={host} screen={screen} ink={ink} /> : <Prepare host={host} screen={screen} ink={ink} />
}

type Parts = { host: DashboardProps['host']; screen: AgreementScreen; ink: Ink }

/** Adding a copy that was already signed: the picker, then back to the booking's agreement. */
function StoreCopy({ host, screen, ink }: Parts) {
  const say = useMessage()
  const t = words(screen)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const choose = async () => {
    setBusy(true)
    setError('')
    try {
      if (!host.upload) throw new Said(t('the_signed_copy_could_not_be_added'))
      if (await host.upload(screen.endpoints.store, 'file', screen, 'pdf') !== undefined) await leave(host, screen.back_to)
    } catch (cause) { setError(say(cause)) } finally { setBusy(false) }
  }
  return <ScrollView style={{ flex: 1, backgroundColor: ink.background }} contentContainerStyle={{ padding: 16, gap: 16 }}>
    <Text style={{ color: ink.text, fontSize: 22, fontWeight: '700' }}>{t('add_a_signed_copy')}</Text>
    {error ? <Failure ink={ink} message={error} /> : null}
    <Button ink={ink} primary testID="picker-store" label={busy ? t('uploading') : t('choose')} busy={busy} onPress={() => void choose()} />
    <Button ink={ink} label={t('cancel')} disabled={busy} onPress={() => void host.openRoute({ to: screen.back_to, presentation: 'page', replace: true })} />
  </ScrollView>
}

function Prepare({ host, screen, ink }: Parts) {
  const say = useMessage()
  const t = useMemo(() => words(screen), [screen])
  const prepare = screen.prepare!
  const [file, setFile] = useState<PickedPdf>()
  const [signers, setSigners] = useState<Signer[]>(() => prepare.signers.map(signer => ({ ...signer })))
  const [fields, setFields] = useState<Field[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'template' | 'store' | 'send' | undefined>()
  const [workspace, setWorkspace] = useState(false)
  const [requestOpen, setRequestOpen] = useState(false)
  const [signersOpen, setSignersOpen] = useState(false)
  const filled = useRef(false)
  const next = useRef(0)
  const chosen = useMemo(() => [...signers.filter(signer => signer.role === 'guest'), ...signers.filter(signer => signer.role === 'host')], [signers])
  const hasGuest = chosen.some(signer => signer.role === 'guest')
  const summary = new Intl.ListFormat(screen.locale, { type: 'conjunction' }).format(chosen.map(signer => signer.role === 'host' && signer.key.startsWith('user:') ? t('agreement_host_last', { name: signer.name }) : signer.name))
  const fail = useCallback((cause: unknown) => setError(say(cause)), [])

  const choose = async () => {
    setError('')
    try {
      if (!host.pdf) throw new Said(t('the_pages_could_not_be_shown'))
      const picked = await host.pdf.pick(screen)
      if (!picked) return
      if (isProtectedPdf(picked.bytes)) throw new Said(t('this_pdf_could_not_be_opened_encrypted_pdfs_cannot_be_signed_here'))
      filled.current = false
      setFile(picked)
      setFields([])
    } catch (cause) { fail(cause) }
  }
  const template = async () => {
    if (!hasGuest) { setError(t('choose_at_least_one_guest_to_sign')); return }
    setBusy('template')
    setError('')
    try {
      const answer = await host.request(screen.endpoints.generate, 'POST', { signers: chosen }) as { file_name?: unknown; pdf_base64?: unknown; fields?: unknown }
      if (typeof answer.file_name !== 'string' || typeof answer.pdf_base64 !== 'string' || !Array.isArray(answer.fields)) throw new Said(t('the_template_could_not_be_filled_from_this_booking'))
      filled.current = true
      setFile({ name: answer.file_name, bytes: bytesFromBase64(answer.pdf_base64) })
      setFields((answer.fields as AgreementPlacedField[]).map(field => ({ ...field, id: next.current++ })))
      setWorkspace(true)
    } catch (cause) { fail(cause) } finally { setBusy(undefined) }
  }
  const storeCopy = async () => {
    setBusy('store')
    setError('')
    try {
      if (!host.upload) throw new Said(t('the_signed_copy_could_not_be_added'))
      if (await host.upload(screen.endpoints.store, 'file', screen, 'pdf') !== undefined) await leave(host, screen.back_to)
    } catch (cause) { fail(cause) } finally { setBusy(undefined) }
  }
  const closeWorkspace = () => {
    setWorkspace(false)
    // A document filled from the template was not chosen: leaving its workspace leaves nothing behind.
    if (filled.current && busy !== 'send') { filled.current = false; setFile(undefined); setFields([]) }
  }
  const send = async (leaseRequest?: LeaseRequest) => {
    if (!file || !host.pdf) return
    setBusy('send')
    setError('')
    try {
      await host.pdf.post(screen.endpoints.send, file, { details: JSON.stringify({ signers: chosen, fields: fields.map(({ id: _id, ...field }) => field), lease_request: leaseRequest }) })
      await leave(host, prepare.request?.after_send_to ?? screen.back_to)
    } catch (cause) {
      const deliveryFailed = prepare.request && (cause as { code?: unknown } | null)?.code === 'DELIVERY_INCOMPLETE'
      setError(say(cause, 'write', t(deliveryFailed ? 'lease_invitation_delivery_failed' : 'the_document_could_not_be_sent')))
    } finally { setBusy(undefined) }
  }

  return <>
    <ScrollView style={{ flex: 1, backgroundColor: ink.background }} contentContainerStyle={{ padding: 16, gap: 16, maxWidth: 720, width: '100%', alignSelf: 'center' }}>
      <Text style={{ color: ink.text, fontSize: 22, fontWeight: '700' }}>{screen.title}</Text>
      <Text style={{ color: ink.secondary, fontSize: 14 }}>{t('agreement_sign_last')}</Text>
      {error && !workspace ? <Failure ink={ink} message={error} dismiss={() => setError('')} label={t('close')} /> : null}
      {prepare.template ? <Card ink={ink} testID="card-template" title={screen.title} summary={t('from_your_template_filled_in_from_this_booking')} action={busy === 'template' ? t('filling') : t('review')} disabled={busy !== undefined} onPress={() => void template()} /> : null}
      <Card ink={ink} testID="card-document" title={prepare.template ? t('or_upload_a_pdf') : screen.title} summary={file?.name ?? t('choose_the_pdf_to_sign')} action={file ? t('replace') : t('choose')} onPress={() => void choose()} />
      <Card ink={ink} testID="card-signers" title={t('signers')} summary={chosen.length ? summary : t('choose_who_signs')} action={t('edit')} onPress={() => setSignersOpen(true)} />
      {prepare.term.length ? <View testID="card-term" style={{ padding: 16, borderRadius: 16, borderWidth: 1, borderColor: ink.border, gap: 8 }}>
        <Text style={{ color: ink.text, fontSize: 15, fontWeight: '600' }}>{t('term')}</Text>
        {prepare.term.map(row => <View key={row.label}><Text style={{ color: ink.secondary, fontSize: 14 }}>{row.label}</Text><Text style={{ color: ink.text, fontSize: 14 }}>{row.detail ? `${row.value} · ${row.detail}` : row.value}</Text></View>)}
      </View> : null}
      {prepare.deposit ? <Card ink={ink} testID="card-deposit" title={prepare.deposit.label} summary={prepare.deposit.line} action={t('edit')} onPress={() => void host.openRoute({ to: prepare.deposit!.to, presentation: 'page' }).catch(fail)} /> : null}
      <Button ink={ink} primary testID="booking-agreement-prepare" label={t('next_mark_where_everyone_signs')} disabled={!file || !hasGuest || busy !== undefined} onPress={() => setWorkspace(true)} />
      {!file || !hasGuest ? <Text style={{ color: ink.secondary, fontSize: 14, textAlign: 'center' }}>{file ? t('choose_at_least_one_guest_to_sign') : t('choose_the_pdf_to_sign_0bc2b4')}</Text> : null}
      <Button ink={ink} testID="booking-agreement-store" label={busy === 'store' ? t('uploading') : t('add_a_copy_that_was_already_signed')} busy={busy === 'store'} disabled={busy !== undefined} onPress={() => void storeCopy()} />
    </ScrollView>
    <SignersDialog ink={ink} t={t} open={signersOpen} available={prepare.signers} chosen={signers} lease={Boolean(prepare.request)} close={() => setSignersOpen(false)}
      save={next => { setSigners(next); setFields(current => current.filter(field => next.some(signer => signer.key === field.signer_key))); setSignersOpen(false) }} />
    {workspace && file ? <Workspace reportError={host.reportError} ink={ink} t={t} screen={screen} file={file} signers={chosen} fields={fields} setFields={setFields} next={next} sending={busy === 'send'} error={error} close={closeWorkspace} send={() => prepare.request ? setRequestOpen(true) : void send()} fail={setError}
      request={requestOpen ? <LeaseRequestSheet screen={screen} ink={ink} signers={chosen} busy={busy === 'send'} error={error}
        close={() => { setRequestOpen(false); setError('') }} send={request => void send(request)} /> : null}
      backFromRequest={() => { setRequestOpen(false); setError('') }} /> : null}
  </>
}

/** Who signs: the booking's guests, the business last, and anyone else by email. */
function SignersDialog({ ink, t, open, available, chosen, lease, close, save }: { ink: Ink; t: ReturnType<typeof words>; open: boolean; available: Signer[]; chosen: Signer[]; lease: boolean; close(): void; save(signers: Signer[]): void }) {
  const [entries, setEntries] = useState<(Signer & { on: boolean })[]>([])
  const [invite, setInvite] = useState({ name: '', email: '' })
  const [error, setError] = useState('')
  const opened = useRef(false)
  if (open && !opened.current) {
    opened.current = true
    const invited = chosen.filter(signer => !available.some(entry => entry.key === signer.key))
    setEntries([...available, ...invited].map(signer => ({ ...signer, on: chosen.some(entry => entry.key === signer.key) })))
    setError('')
  } else if (!open) opened.current = false
  const add = (role: Signer['role']) => {
    const email = invite.email.trim().toLowerCase()
    if (entries.some(entry => entry.key === `email:${email}`)) { setError(t('value_1_is_already_on_the_list', { value_1: email })); return }
    const host = entries.findIndex(entry => entry.role === 'host')
    const entry = { key: `email:${email}`, name: invite.name.trim(), email, role, on: true }
    setEntries(host < 0 ? [...entries, entry] : [...entries.slice(0, host), entry, ...entries.slice(host)])
    setInvite({ name: '', email: '' })
    setError('')
  }
  return <PageSheet visible={open} title={t('signers')} ink={ink} close={close}>
    <FieldScroll style={{ flex: 1, backgroundColor: ink.background }} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <Text style={{ color: ink.secondary, fontSize: 14 }}>{t('each_guest_is_emailed_a_link_to_sign_you_sign_last')}</Text>
      {entries.map(entry => <Checkbox key={entry.key} ink={ink} checked={entry.on} label={entry.role === 'host' && entry.key.startsWith('user:') ? t('value_1_you', { value_1: entry.name }) : entry.name}
        description={entry.email} disabled={entry.role === 'host' && entry.key.startsWith('user:')} setChecked={on => setEntries(entries.map(other => other === entry ? { ...entry, on } : other))} />)}
      <Text style={{ color: ink.text, fontSize: 15, fontWeight: '600', marginTop: 8 }}>{t('someone_else_by_email')}</Text>
      <TextField testID="invite-name" value={invite.name} onChangeText={name => setInvite({ ...invite, name })} placeholder={t('full_name')} placeholderTextColor={ink.secondary} autoComplete="off" ink={ink} />
      <TextField testID="invite-email" value={invite.email} onChangeText={email => setInvite({ ...invite, email })} placeholder={t('email')} placeholderTextColor={ink.secondary} keyboardType="email-address" autoCapitalize="none" autoComplete="off" ink={ink} />
      <Button ink={ink} label={t('add')} disabled={!invite.name.trim() || !isEmailAddress(invite.email.trim())} onPress={() => add('guest')} />
      {lease ? <Button ink={ink} label={t('lease_add_coowner')} disabled={!invite.name.trim() || !isEmailAddress(invite.email.trim())} onPress={() => add('host')} /> : null}
      {error ? <Failure ink={ink} message={error} /> : null}
      <Button ink={ink} primary label={t('done')} disabled={!entries.some(entry => entry.on && entry.role === 'guest')} onPress={() => save(entries.filter(entry => entry.on).map(({ key, name, role, email }) => ({ key, name, role, email })))} />
    </FieldScroll>
  </PageSheet>
}

/** Mark where everyone signs: the PDF's page with each signer's signature and date as fields to drag into place. */
function Workspace({ reportError, ink, t, screen, file, signers, fields, setFields, next, sending, error, close, send, fail, request, backFromRequest }: {
  reportError: DashboardProps['host']['reportError']; ink: Ink; t: ReturnType<typeof words>; screen: AgreementScreen; file: PickedPdf; signers: Signer[]; fields: Field[]; setFields: React.Dispatch<React.SetStateAction<Field[]>>
  next: React.MutableRefObject<number>; sending: boolean; error: string; close(): void; send(): void; fail(label: string): void; request: React.ReactNode; backFromRequest(): void
}) {
  const { width } = useWindowDimensions()
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(0)
  const [pdfFailure, setPdfFailure] = useState(false)
  const [zoom, setZoom] = useState(1)
  const pageOverlay = useRef<React.ComponentRef<typeof View>>(null)
  const source = useMemo(() => ({ bytes: file.bytes }), [file])
  const sizes = screen.prepare!.field_sizes
  const first = (signer: Signer) => signer.role === 'host' && signer.key.startsWith('user:') ? t('you_08b041') : signer.name.split(' ')[0]!
  const kindLabel = (kind: Field['kind']) => t(FIELD_LABEL[kind])
  const fieldLabel = (field: Field) => { const signer = signers.find(entry => entry.key === field.signer_key); return `${signer ? first(signer) : t('removed_signer')} · ${kindLabel(field.kind)}` }
  const place = (signerKey: string, kind: Field['kind'], position?: { x: number; y: number }) => {
    const size = sizes[kind]!
    const id = next.current++
    const x = position ? fitOnPage(position.x - size.width / 2, size.width) : id % 2 ? 0.56 : 0.08
    const y = position ? fitOnPage(position.y - size.height / 2, size.height) : Math.min(0.6 + (id % 6) * 0.06, 1 - size.height)
    setFields(current => [...current, { id, signer_key: signerKey, kind, page: shown, x, y, ...size }])
  }
  const placeFromPalette = (signerKey: string, kind: Field['kind'], x: number, y: number) => {
    pageOverlay.current?.measureInWindow((left, top, pageWidth, pageHeight) => {
      if (x >= left && x <= left + pageWidth && y >= top && y <= top + pageHeight) {
        place(signerKey, kind, { x: (x - left) / pageWidth, y: (y - top) / pageHeight })
      }
    })
  }
  const unplaced = signers.find(signer => !fields.some(field => field.signer_key === signer.key && field.kind === 'signature'))
  const readiness = unplaced ? unplaced.role === 'host' ? t('agreement_add_own_signature') : t('agreement_add_signature', { name: unplaced.name }) : t('agreement_signatures_placed')
  const failedPdf = useCallback((label: string) => { setPdfFailure(true); fail(label) }, [fail])
  const shown = page || 1
  const base = Math.min(width - 32, 800)
  const round = (value: number) => Math.round(value * 10) / 10
  const control = (label: string, onPress: () => void, disabled: boolean, glyph: string) => <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: ink.border, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.card }}>
    <Text style={{ color: disabled ? ink.disabled : ink.text, fontSize: 20 }}>{glyph}</Text></Pressable>
  return <PageSheet title={request ? t('request_signatures') : screen.title} ink={ink} busy={sending} close={request ? backFromRequest : close}>
    {request}
    <View testID="fullscreen-field-workspace" style={{ display: request ? 'none' : 'flex', flex: 1, backgroundColor: ink.background }}>
      <Text style={{ color: ink.secondary, fontSize: 13, paddingHorizontal: 16, paddingTop: 8 }}>{t(screen.prepare!.request ? 'lease_field_instructions' : 'add_each_signer_s_signature_and_date_then_drag_them_onto_the')}</Text>
      <ScrollView horizontal style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, padding: 12 }}>
        {signers.map(signer => {
          const label = signer.role === 'host' && signer.key.startsWith('user:') ? t('your_fields') : t('value_1_s_fields', { value_1: signer.name })
          const kinds = screen.prepare!.request ? ['name', 'email', 'signature', 'initial', 'date'] as const : AGREEMENT_FIELD_KINDS
          return <View key={signer.key} style={{ gap: 6, paddingRight: 12, borderRightWidth: 1, borderRightColor: ink.border }}>
            <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {kinds.filter(kind => Boolean(sizes[kind])).map(kind => <FieldPreset key={kind} ink={ink} kind={kind} label={kindLabel(kind)}
                accessibilityLabel={`${label} · ${kindLabel(kind)}`} disabled={!pages}
                place={() => place(signer.key, kind)} drop={(x, y) => placeFromPalette(signer.key, kind, x, y)} />)}
            </View>
          </View>
        })}
      </ScrollView>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        {/* On a wide screen the pages are a rail of thumbnails beside the page, as Vue's: the open one ringed, any one opened by a tap. */}
        {width >= 768 && pages > 1 ? <ScrollView testID="agreement-pages-rail" style={{ width: 200, flexGrow: 0, borderRightWidth: 1, borderRightColor: ink.border }} contentContainerStyle={{ padding: 12, gap: 12 }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 14, fontWeight: '600' }}>{t('pages')}</Text>
          {Array.from({ length: pages }, (_, index) => index + 1).map(number => <Pressable key={number} accessibilityRole="button" accessibilityLabel={t('page_value_1_of_value_2', { value_1: number, value_2: pages })}
            aria-selected={number === shown} onPress={() => setPage(number)}
            style={{ flexDirection: 'row', gap: 8, padding: 6, borderRadius: 8, borderWidth: 2, borderColor: number === shown ? ink.text : 'transparent' }}>
            <Text style={{ width: 16, color: ink.secondary, fontSize: 12 }}>{number}</Text>
            <View pointerEvents="none" style={{ flex: 1, borderWidth: 1, borderColor: ink.border, borderRadius: 4, overflow: 'hidden' }}>
              <Suspense fallback={null}><PdfPages source={source} reportError={reportError} failureLabel={t('document_open_failed')} only={number} scale={0.4} maxWidth={160} onError={fail} /></Suspense>
            </View>
          </Pressable>)}
        </ScrollView> : null}
        <ScrollView style={{ flex: 1, backgroundColor: ink.border }} contentContainerStyle={{ padding: 16 }}>
          <ScrollView horizontal contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
            <View style={{ width: base * zoom }}>
              <Suspense fallback={null}><PdfPages source={source} reportError={reportError} failureLabel={t('document_open_failed')} only={shown} scale={1.5 * zoom} maxWidth={4000} onCount={setPages} onError={failedPdf}
                overlay={current => <View ref={pageOverlay} collapsable={false} pointerEvents="box-none" style={{ flex: 1 }}>
                  {fields.filter(field => field.page === current).map(field => <FieldBox key={field.id} field={field} label={fieldLabel(field)} remove={t('remove_value_1', { value_1: fieldLabel(field) })}
                    move={(x, y) => setFields(all => all.map(entry => entry.id === field.id ? { ...entry, x, y } : entry))} drop={() => setFields(all => all.filter(entry => entry.id !== field.id))} />)}
                </View>} /></Suspense>
            </View>
          </ScrollView>
        </ScrollView>
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 12, padding: 8 }}>
        {control(t('previous_page'), () => setPage(shown - 1), shown <= 1, '‹')}
        <Text style={{ color: ink.secondary, fontSize: 13 }}>{t('page_value_1_of_value_2', { value_1: shown, value_2: pages })}</Text>
        {control(t('next_page'), () => setPage(shown + 1), shown >= pages, '›')}
        {control(t('zoom_out'), () => setZoom(round(zoom - 0.2)), zoom <= 0.6, '−')}
        {control(t('zoom_in'), () => setZoom(round(zoom + 0.2)), zoom >= 2.2, '+')}
      </View>
      <View style={{ padding: 16, gap: 12, borderTopWidth: 1, borderTopColor: ink.border }}>
        <Text accessibilityRole="alert" style={{ color: error ? ink.accent : ink.secondary, fontSize: 14 }}>{error || readiness}</Text>
        <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 1 }}><Button ink={ink} label={t('back')} disabled={sending} onPress={close} /></View>
          <View style={{ flex: 2 }}><Button ink={ink} primary testID="request-signatures-button" label={t('request_signatures')} busy={sending} disabled={!pages || pdfFailure || Boolean(unplaced)} onPress={send} /></View>
        </View>
      </View>
    </View>
  </PageSheet>
}

function fitOnPage(value: number, size: number) {
  return Math.min(Math.max(value, 0), 1 - size)
}

/** A preset can be tapped using a keyboard or dragged from the palette to the page. */
function FieldPreset({ ink, kind, label, accessibilityLabel, disabled, place, drop }: {
  ink: Ink; kind: Field['kind']; label: string; accessibilityLabel: string; disabled: boolean; place(): void; drop(x: number, y: number): void
}) {
  const latest = useRef({ disabled, drop })
  latest.current = { disabled, drop }
  const responder = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_event, gesture) => !latest.current.disabled && gesture.dy > 6 && gesture.dy > Math.abs(gesture.dx),
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_event, gesture) => latest.current.drop(gesture.moveX, gesture.moveY),
  })).current
  return <View {...responder.panHandlers}>
    <Pressable testID={`place-${kind}`} accessibilityRole="button" accessibilityLabel={accessibilityLabel} disabled={disabled} onPress={place}
      style={{ paddingHorizontal: 12, minHeight: 44, justifyContent: 'center', borderRadius: 8, borderWidth: 1, borderColor: ink.border }}>
      <Text style={{ color: ink.text, fontSize: 14 }}>{label}</Text>
    </Pressable>
  </View>
}

/** One placed field, dragged by its body within the page it sits on, removed by its ×. */
function FieldBox({ field, label, remove, move, drop }: { field: Field; label: string; remove: string; move(x: number, y: number): void; drop(): void }) {
  const page = useRef({ width: 1, height: 1 })
  const start = useRef({ x: 0, y: 0 })
  const latest = useRef({ field, move })
  latest.current = { field, move }
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { start.current = { x: latest.current.field.x, y: latest.current.field.y } },
    onPanResponderMove: (_event, gesture) => latest.current.move(
      fitOnPage(start.current.x + gesture.dx / page.current.width, latest.current.field.width),
      fitOnPage(start.current.y + gesture.dy / page.current.height, latest.current.field.height)),
  })).current
  return <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }} onLayout={event => { page.current = event.nativeEvent.layout }}>
    <View testID="placed-field" {...responder.panHandlers}
      style={{ position: 'absolute', left: `${field.x * 100}%`, top: `${field.y * 100}%`, width: `${field.width * 100}%`, height: `${field.height * 100}%`, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
        paddingHorizontal: 6, borderWidth: 2, borderStyle: 'dashed', borderColor: paper.accent, backgroundColor: paper.background, borderRadius: 4 }}>
      <Text numberOfLines={1} style={{ flex: 1, color: paper.text, fontSize: 12, fontWeight: '600' }}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={remove} hitSlop={8} onPress={drop}><Text style={{ color: paper.text, fontSize: 14 }}>×</Text></Pressable>
    </View>
  </View>
}
