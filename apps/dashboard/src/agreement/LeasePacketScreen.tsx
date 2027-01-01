import { useState } from 'react'
import { ScrollView } from 'react-native'
import { Text } from '../Typography'
import type { AgreementScreen } from '../../../../shared/booking-agreement-screen'
import type { DashboardHost, PickedPdf } from '../host'
import { Said } from '../catalog/ink'
import { leave, useMessage, words } from './common'
import { Button, Card, Failure, type Ink } from './ui'

export function LeasePacketScreen({ host, screen, ink, upload }: {
  host: DashboardHost; screen: AgreementScreen; ink: Ink; upload: NonNullable<AgreementScreen['lease_upload']>
}) {
  const t = words(screen)
  const say = useMessage()
  const [files, setFiles] = useState<PickedPdf[]>([])
  const [busy, setBusy] = useState<'picking' | 'saving'>()
  const [error, setError] = useState('')
  const pick = async () => {
    setBusy('picking')
    setError('')
    try {
      if (!host.pdf) throw new Said(t('lease_packet_could_not_be_opened'))
      const picked = await host.pdf.pick(screen)
      if (picked) setFiles(current => [...current, picked])
    } catch (cause) { setError(say(cause)) } finally { setBusy(undefined) }
  }
  const save = async (template: boolean) => {
    setBusy('saving')
    setError('')
    try {
      if (!host.pdf) throw new Said(t('lease_packet_could_not_be_opened'))
      await host.pdf.post(upload.path, template ? [] : files, { intent: screen.intent, version: String(upload.version), source: template ? 'template' : 'uploaded' })
      await leave(host, upload.next_to)
    } catch (cause) { setError(say(cause)) } finally { setBusy(undefined) }
  }
  return <ScrollView style={{ flex: 1, backgroundColor: ink.background }} contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 720, width: '100%', alignSelf: 'center' }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 24, fontWeight: '700' }}>{t('lease_documents')}</Text>
    <Text style={{ color: ink.secondary, fontSize: 14 }}>{t('lease_upload_in_order', { value_1: upload.max_files })}</Text>
    <Text style={{ color: ink.secondary, fontSize: 14 }}>{upload.limit_note}</Text>
    {files.map((file, index) => <Card key={`${index}:${file.name}`} ink={ink} title={file.name} action={t('remove_value_1', { value_1: file.name })} disabled={busy !== undefined}
      onPress={() => setFiles(current => current.filter((_, position) => position !== index))} />)}
    {error ? <Failure ink={ink} message={error} /> : null}
    <Button ink={ink} label={t('add_a_pdf')} disabled={busy !== undefined || files.length >= upload.max_files} busy={busy === 'picking'} onPress={() => void pick()} />
    {screen.intent === 'send' && screen.prepare?.template ? <Button ink={ink} label={t('lease_use_template')} disabled={busy !== undefined} onPress={() => void save(true)} /> : null}
    <Button ink={ink} label={t('next')} primary disabled={!files.length || busy !== undefined} busy={busy === 'saving'} onPress={() => void save(false)} />
    <Button ink={ink} label={t('back')} disabled={busy !== undefined} onPress={() => { void host.openRoute({ to: screen.back_to, presentation: 'page', replace: true }).catch(cause => setError(say(cause))) }} />
  </ScrollView>
}
