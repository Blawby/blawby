import React, { useState } from 'react'
import { View } from 'react-native'
import { Text } from '../Typography'
import { Checkbox, TextField } from '../FormControls'
import { Avatar } from '../catalog/Rows'
import { FieldScroll } from '../KeyboardSpace'
import type { AgreementScreen } from '../../../../shared/booking-agreement-screen'
import { words } from './common'
import { Button, Failure, type Ink } from './ui'
import type { Signer } from './PrepareScreen'

export type LeaseRequest = { personal_note: string; email_signed_copy: boolean; accepted_terms: boolean }

export function LeaseRequestSheet({ screen, ink, signers, busy, error, close, send }: {
  screen: AgreementScreen; ink: Ink; signers: Signer[]; busy: boolean; error: string
  close(): void; send(request: LeaseRequest): void
}) {
  const request = screen.prepare!.request!
  const t = words(screen)
  const [note, setNote] = useState(request.personal_note)
  const [copy, setCopy] = useState(request.email_signed_copy)
  const [terms, setTerms] = useState(false)
  const [preview, setPreview] = useState(false)
  const label = { color: ink.text, fontSize: 15, fontWeight: '600' as const }
  const detail = { color: ink.secondary, fontSize: 14 }
  const recipients = signers.filter(signer => !(signer.role === 'host' && signer.key.startsWith('user:')))
  return <FieldScroll testID="lease-request-sheet" style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 20, maxWidth: 620, width: '100%', alignSelf: 'center' }}>
      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={label}>{t('lease_electronic_signing')}</Text>
        <Text style={detail}>{t('lease_email_recipients')}</Text>
        {recipients.map(signer => <View key={signer.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: ink.border }}>
          <Avatar ink={ink} size={36} label={signer.name} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={label}>{signer.name}</Text>
            <Text style={detail}>{[t(signer.role === 'guest' ? 'lease_tenant' : 'lease_landlord'), signer.email].filter(Boolean).join(' · ')}</Text>
          </View>
        </View>)}
        <Button ink={ink} label={t('lease_email_preview')} onPress={() => setPreview(!preview)} />
        {preview ? <View testID="lease-email-preview" style={{ gap: 8, padding: 12, borderWidth: 1, borderColor: ink.border }}>
          <Text style={label}>{request.preview_subject}</Text>
          <Text style={detail}>{request.preview_intro}</Text>
          <Text style={detail}>{note.trim()}</Text>
          <Text style={{ ...label, color: ink.accent }}>{request.preview_action}</Text>
        </View> : null}
      </View>
      <View style={{ gap: 8 }}>
        <Text style={label}>{t('lease_personal_note')}</Text>
        <TextField ink={ink} testID="lease-personal-note" accessibilityLabel={t('lease_personal_note')} multiline value={note}
          onChangeText={setNote} maxLength={request.max_note_length} editable={!busy} />
      </View>
      <Text style={detail}>{t('lease_signing_order')}</Text>
      <Checkbox ink={ink} checked={copy} setChecked={setCopy} disabled={busy} label={t('lease_email_signed_copy')} />
      <Checkbox ink={ink} checked={terms} setChecked={setTerms} disabled={busy} label={t('lease_agree_to_terms')} description={request.terms} />
      {error ? <Failure ink={ink} message={error} /> : null}
      <Button ink={ink} primary busy={busy} disabled={!note.trim() || !terms}
        label={t(busy ? 'lease_sending' : 'lease_send_request')} onPress={() => send({ personal_note: note.trim(), email_signed_copy: copy, accepted_terms: terms })} />
      <Button ink={ink} label={t('back')} disabled={busy} onPress={close} />
    </FieldScroll>
}
