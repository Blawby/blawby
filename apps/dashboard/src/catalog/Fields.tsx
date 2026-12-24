import React, { useState } from 'react'
import { ActivityIndicator, Image, Pressable, View } from 'react-native'
import { Text } from '../Typography'
import type { CatalogField, CatalogScreenDocument } from '../../../../shared/catalog-screen'
import type { CountryCode } from '../../../../utils/phone'
import type { DashboardHost } from '../host'
import { useMessage, writeDone, type CatalogInk } from './ink'
import { TextField } from '../FormControls'

type Edit = NonNullable<CatalogField['edit']>
const region = () => Intl.DateTimeFormat().resolvedOptions().locale.split('-')[1]?.toUpperCase() as CountryCode | undefined

/** An account field edited in place — name, photo, phone — each written through Better Auth's own endpoint. */
function FieldEdit({ field, edit, host, ink, size, open, toggle, saved }: {
  field: CatalogField; edit: Edit; host: DashboardHost; ink: CatalogInk; size?: number; open: boolean; toggle(): void; saved(): Promise<void>
}) {
  const say = useMessage()
  const [draft, setDraft] = useState(field.value)
  const [code, setCode] = useState('')
  const [phone, setPhone] = useState({ number: '', display: '' })
  const [verifying, setVerifying] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const verify = edit.kind === 'verify_phone_number' ? edit.verify : undefined
  const dirty = draft.trim() !== field.value && (field.kind !== 'phone' || Boolean(draft.trim()))
  async function run(work: () => Promise<void>) {
    if (pending) return
    setPending(true)
    setFailure('')
    try { await work() } catch (cause) { setFailure(say(cause)) } finally { setPending(false) }
  }
  const done = async () => { await host.account?.refreshSession(); await saved() }
  const button = (label: string, onPress: () => void, enabled = true) => <Pressable accessibilityRole="button" disabled={!enabled || pending} onPress={onPress}
    style={{ padding: 12, borderRadius: 8, backgroundColor: !enabled ? ink.disabled_fill : ink.text, alignSelf: 'flex-start' }}>
    {pending ? <ActivityIndicator /> : <Text style={{ color: !enabled ? ink.disabled : ink.background }}>{label}</Text>}</Pressable>
  return <View style={{ gap: 12, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: ink.border }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
      {field.kind === 'photo' && (field.display_url || field.value) ? <Image accessibilityLabel={field.label} source={{ uri: field.display_url || field.value }}
        style={{ width: size ?? 48, height: size ?? 48, borderRadius: (size ?? 48) / 2 }} /> : null}
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{field.label}</Text>
        {field.kind !== 'photo' && !open && (field.value || field.empty_label) ? <Text style={{ color: ink.secondary }}>{field.display_value || field.value || field.empty_label}</Text> : null}
        {field.badge ? <Text style={{ color: ink.secondary }}>{field.badge.label}</Text> : null}
        {field.hint ? <Text style={{ color: ink.secondary }}>{field.hint}</Text> : null}
      </View>
      {edit.kind === 'upload_avatar' && !host.upload && !edit.remove ? null : <Pressable accessibilityRole="button" disabled={pending} onPress={() => { setDraft(field.value); setVerifying(false); toggle() }}>
        <Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{open ? edit.cancel_label : edit.label}</Text></Pressable>}
    </View>
    {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {open && edit.kind === 'upload_avatar' && <View style={{ gap: 12 }}>
      {host.upload ? button(edit.label, () => void run(async () => {
        const response = await host.upload!(edit.path, edit.field, edit).catch(writeDone(host))
        if (response === undefined) return
        const warning = (response as { previous_image_cleanup_error?: unknown }).previous_image_cleanup_error
        if (typeof warning === 'string') setFailure(warning)
        await done()
      })) : null}
      {edit.remove && <Pressable accessibilityRole="button" disabled={pending} onPress={() => void run(async () => {
        await host.request(edit.remove!.path, 'POST', { [edit.remove!.field]: null }).catch(writeDone(host))
        await done()
      })}><Text style={{ color: ink.accent }}>{edit.remove.label}</Text></Pressable>}
    </View>}
    {open && edit.kind !== 'upload_avatar' && !verifying && <View style={{ gap: 12 }}>
      <TextField accessibilityLabel={field.label} autoFocus editable={!pending} value={draft} onChangeText={setDraft}
        keyboardType={edit.kind === 'verify_phone_number' ? 'phone-pad' : 'default'} ink={ink} />
      {button(edit.save_label, () => void run(async () => {
        if (edit.kind === 'update_profile_name') {
          await host.request(edit.path, 'POST', { name: draft.trim() }).catch(writeDone(host))
          await done()
        } else if (edit.kind === 'verify_phone_number') {
          // libphonenumber's metadata is read only by the reader who saves a phone number.
          const { formatPhone, parsePhoneOrThrow } = await import('../../../../utils/phone')
          const number = parsePhoneOrThrow(draft, { defaultCountry: region() })
          await host.request(edit.path, 'POST', { phoneNumber: number }).catch(writeDone(host))
          setPhone({ number, display: formatPhone(number) })
          setCode('')
          setVerifying(true)
        }
      }), dirty)}
    </View>}
    {open && verify && verifying && <View accessibilityLabel={verify.title} role="group" style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: ink.border, borderRadius: 12 }}>
      <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600' }}>{verify.title}</Text>
      <Text style={{ color: ink.secondary }}>{verify.detail.replace('{phone}', phone.display)}</Text>
      <TextField accessibilityLabel={verify.code_label} keyboardType="number-pad" autoComplete="one-time-code" maxLength={verify.code_length}
        editable={!pending} value={code} onChangeText={setCode} ink={ink} />
      {button(verify.label, () => void run(async () => {
        await host.request(verify.path, 'POST', { phoneNumber: phone.number, code, updatePhoneNumber: true }).catch(writeDone(host))
        await done()
        setVerifying(false)
      }), code.length === verify.code_length)}
    </View>}
  </View>
}

export function FieldEdits({ doc, host, ink, saved }: { doc: CatalogScreenDocument; host: DashboardHost; ink: CatalogInk; saved(): Promise<void> }) {
  const [open, setOpen] = useState<string>()
  const edits = doc.fields.flatMap(field => field.edit ? [<FieldEdit key={field.key} field={field} edit={field.edit} host={host} ink={ink} size={doc.image_size}
    open={open === field.key} toggle={() => setOpen(current => current === field.key ? undefined : field.key)}
    saved={async () => { setOpen(current => current === field.key ? undefined : current); await saved() }} />] : [])
  // With nothing to edit it draws nothing, so the screen's gap does not open under a form's footer.
  return edits.length ? <View>{edits}</View> : null
}
