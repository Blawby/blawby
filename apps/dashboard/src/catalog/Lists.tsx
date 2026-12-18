import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, ScrollView, View } from 'react-native'
import { Text, TextInput } from '../Typography'
import { Modal } from '../Dialog'
import type { CatalogListEdit, CatalogScreenDocument, DeleteCatalogSection } from '../../../../shared/catalog-screen'
import type { DashboardHost } from '../host'
import { EmptyPanel } from './Chrome'
import { ChevronRight } from '../Glyphs'
import { ArrowDown, ArrowUp } from '../ScreenGlyphs'
import { useMessage, type CatalogInk } from './ink'
import { useLink } from './link'
import { SectionHeading } from '../FormControls'

type Group = NonNullable<CatalogScreenDocument['groups']>[number]
const same = (left: readonly string[], right: readonly string[]) => JSON.stringify(left) === JSON.stringify(right)

/** The membership write one list edit makes, read back before it is reported saved. */
export async function writeListEdit(host: DashboardHost, action: CatalogListEdit, ids: string[], expected: string[], target?: NonNullable<CatalogListEdit['targets']>[number]) {
  const moving = action.mode === 'move' ? target : undefined
  const addingToTarget = action.mode === 'add' && action.targets !== undefined
  const path = addingToTarget ? target?.path : action.path
  const collectionId = addingToTarget ? target?.id : action.collection_id
  if (!path || action.resource === 'items' && !collectionId || action.mode === 'move' && !moving) throw new Error('Choose a destination from the current list.')
  await host.request(path, 'PUT', action.resource === 'sections'
    ? { collection_ids: ids, expected_collection_ids: expected, location_id: action.location_id ?? null }
    : { product_ids: ids, expected_product_ids: expected, ...(moving ? { move_to: { collection_id: moving.id, expected_product_ids: moving.expected_ids } } : {}) })
}

/** A list whose rows can be reordered, removed, moved or added to, with its dialogs. */
export function EditableList({ doc, group, host, ink, go, saved, confirm }: {
  doc: CatalogScreenDocument; group: Group; host: DashboardHost; ink: CatalogInk; go(to: string): void; saved(): Promise<void>; confirm(action: DeleteCatalogSection): Promise<boolean>
}) {
  const say = useMessage()
  const anchor = useLink()
  const list = group.list!
  const rows = doc.rows.filter(row => row.group === group.id)
  const find = (id?: string) => rows.find(row => row.id === id)
  const edit = (id?: string) => { const action = find(id)?.action; return action?.kind === 'catalog_list_edit' ? action : undefined }
  const add = find(list.add_id), order = edit(list.order_id), move = edit(list.move_id), remove = edit(list.remove_id)
  const extraLinks = rows.filter(row => row.to && row.native === 'menu')
  const source = rows.filter(row => row.to && !row.action && row.id !== list.add_id && row.native !== 'menu')
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [draft, setDraft] = useState<string[]>()
  const [draftExpected, setDraftExpected] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<string>()
  const [failure, setFailure] = useState('')
  const [active, setActive] = useState<CatalogListEdit>()
  const [targetId, setTargetId] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const readOnly = !add && !order && !remove && !move && !source.some(row => row.remove_action)
  const sourceIds = source.map(row => row.id)
  const items = (draft ?? sourceIds).flatMap(id => { const row = source.find(entry => entry.id === id); return row ? [row] : [] })
  function clear() { setFailure(''); setActive(undefined); setEditing(false); setSelected([]); setDraft(undefined); setDraftExpected(undefined) }
  function open(action: CatalogListEdit) { setActive(action); setTargetId(''); setChosen([]); setSearch(''); setFailure('') }
  async function refresh() { clear(); await saved() }
  function reorder(id: string, direction: -1 | 1) {
    const values = draft?.slice()
    if (!values) return
    const index = values.indexOf(id)
    const neighbor = values[index + direction]
    if (index < 0 || !neighbor) return
    values[index] = neighbor
    values[index + direction] = id
    setDraft(values)
  }
  async function submit(action: CatalogListEdit) {
    if (busy) return
    const advertised = new Set(action.choices.map(choice => choice.id))
    const expected = draftExpected ?? action.expected_ids
    const ordered = (draft ?? expected).filter(id => advertised.has(id))
    let position = 0
    const intended = expected.map(id => advertised.has(id) && ordered[position] ? ordered[position++]! : id)
    const selection = action.mode === 'add' ? chosen : action.mode === 'order' ? [] : selected
    const changes = new Set(selection.filter(id => advertised.has(id)))
    const ids = action.mode === 'add' ? [...expected, ...changes] : intended.filter(id => !changes.has(id))
    const target = action.mode === 'move' ? action.targets?.find(option => option.id === targetId) : undefined
    if (action.mode === 'move' && !target) return
    setBusy(true)
    setFailure('')
    try {
      await writeListEdit(host, action, ids, expected, target)
      clear()
      await saved()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  async function toggle(next: boolean) {
    if (busy) return
    if (next) { setEditing(true); setDraft(sourceIds); setDraftExpected(order?.expected_ids.slice()); return }
    if (!order || same(draft ?? [], sourceIds)) clear()
    else await submit(order)
  }
  async function deleteSection(action: DeleteCatalogSection, id: string) {
    if (busy || !await confirm(action)) return
    setBusy(true)
    setRemoving(id)
    setFailure('')
    try {
      await host.request(action.path, 'DELETE')
      setDraft(current => current?.filter(item => item !== id))
      setDraftExpected(current => current?.filter(item => item !== id))
      await saved()
    } catch (cause) { setFailure(say(cause)) } finally { setBusy(false); setRemoving(undefined) }
  }
  const choices = (active?.choices ?? []).filter(choice => (choice.label + ' ' + (choice.summary ?? '')).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const button = (label: string, onPress: () => void, extra: { testID?: string; disabled?: boolean; solid?: boolean } = {}) =>
    <Pressable key={label} testID={extra.testID} accessibilityRole="button" accessibilityLabel={label} disabled={busy || extra.disabled} onPress={onPress}
      style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: busy || extra.disabled ? ink.disabled_fill : extra.solid ? ink.text : ink.card }}>
      <Text style={{ color: busy || extra.disabled ? ink.disabled : extra.solid ? ink.background : ink.text }}>{label}</Text></Pressable>
  return <View testID={`menu-scope-${group.id}`} style={{ gap: doc.presentation.gap }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <SectionHeading label={group.label} ink={ink} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        {extraLinks.map(row => <Pressable key={row.id} {...anchor(row.to, () => go(row.to!))}><Text style={{ color: ink.text, textDecorationLine: 'underline' }}>{row.label}</Text></Pressable>)}
        {editing && selected.length ? <>
          {move && button(move.label, () => open(move), { testID: 'product-move-open' })}
          {remove && button(remove.label, () => void submit(remove), { testID: 'product-remove-from-section' })}
        </> : null}
        {!readOnly && (items.length || editing) ? button(editing ? list.done_label : list.edit_label, () => void toggle(!editing), { testID: 'list-editor-toggle', solid: editing }) : null}
        {!readOnly && add && !editing ? button(add.label, () => add.to ? go(add.to) : add.action?.kind === 'catalog_list_edit' && open(add.action), { testID: 'list-editor-add' }) : null}
      </View>
    </View>
    {items.length ? items.map((row, index) => {
      const selectable = Boolean(remove || move)
      const link = !editing && row.to
      return <View key={row.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: ink.border }}>
        {!readOnly && editing && selectable ? <Pressable testID={`list-editor-select-${row.id}`} accessibilityRole="checkbox" accessibilityLabel={row.label}
          aria-checked={selected.includes(row.id)} disabled={busy}
          onPress={() => setSelected(current => current.includes(row.id) ? current.filter(id => id !== row.id) : [...current, row.id])}
          style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: ink.text, backgroundColor: selected.includes(row.id) ? ink.text : undefined }} /> : null}
        {!readOnly && editing && !selectable && row.remove_action ? <Pressable accessibilityRole="button" accessibilityLabel={`${row.remove_action.label} ${row.label}`} disabled={busy}
          onPress={() => void deleteSection(row.remove_action!, row.id)} style={{ padding: 4 }}>
          {removing === row.id ? <ActivityIndicator /> : <Text style={{ color: ink.accent, fontSize: 20 }}>−</Text>}</Pressable> : null}
        <Pressable testID={`${row.native === 'section' ? 'collection-' : 'product-'}${row.id}`} disabled={!link} {...(link ? anchor(row.to, () => go(row.to!)) : {})}
          style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: doc.presentation.gap }}>
          {row.image ? <Image accessibilityIgnoresInvertColors source={{ uri: row.image }} style={{ width: doc.image_size, height: doc.image_size, borderRadius: 8 }} /> : null}
          <View style={{ flex: 1 }}>
            <Text style={{ color: ink.text, fontWeight: '600', fontSize: doc.presentation.title_size }}>{row.label}</Text>
            {row.summary ? <Text style={{ color: ink.secondary, fontSize: doc.presentation.body_size }}>{row.summary}</Text> : null}
          </View>
          {link ? <ChevronRight size={20} color={ink.secondary} /> : null}
        </Pressable>
        {!readOnly && editing && order ? <View style={{ flexDirection: 'row' }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`${order.labels.up ?? ''} ${row.label}`.trim()} disabled={busy || index === 0} onPress={() => reorder(row.id, -1)} style={{ padding: 8 }}>
            <ArrowUp size={18} color={busy || index === 0 ? ink.disabled : ink.text} /></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`${order.labels.down ?? ''} ${row.label}`.trim()} disabled={busy || index === items.length - 1} onPress={() => reorder(row.id, 1)} style={{ padding: 8 }}>
            <ArrowDown size={18} color={busy || index === items.length - 1 ? ink.disabled : ink.text} /></Pressable>
        </View> : null}
      </View>
    }) : <EmptyPanel testID="list-editor-empty" title={list.empty_title} illustration={list.empty_illustration} size={doc.empty_image_size} ink={ink} />}
    {!!failure && !active && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
    {!!failure && !active && order?.labels.use_current ? button(order.labels.use_current, () => void refresh()) : null}
    <Modal visible={Boolean(active)} transparent animationType="fade" onRequestClose={() => { if (!busy) setActive(undefined) }}>
      {active ? <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ink.scrim }}>
        <View role="dialog" accessibilityLabel={active.title} accessibilityViewIsModal style={{ maxHeight: '90%', gap: 12, padding: 20, borderRadius: 16, backgroundColor: ink.background, maxWidth: 480, width: '100%', alignSelf: 'center' }}>
          <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 20 }}>{active.title}</Text>
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {active.mode === 'move' ? <>
              {active.labels.select_target ? <Text style={{ color: ink.text, fontWeight: '500' }}>{active.labels.select_target}</Text> : null}
              {active.targets?.length ? active.targets.map(target => <Pressable key={target.id} accessibilityRole="radio" aria-checked={targetId === target.id}
                onPress={() => setTargetId(target.id)} style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: targetId === target.id ? ink.text : ink.border }}>
                <Text style={{ color: ink.text, fontWeight: '600' }}>{target.label}</Text>
                {target.summary ? <Text style={{ color: ink.secondary }}>{target.summary}</Text> : null}
              </Pressable>) : <Text style={{ color: ink.secondary }}>{active.labels.empty}</Text>}
            </> : <>
              {active.create ? button(active.create.label, () => { setActive(undefined); go(active.create!.to) }) : null}
              {active.labels.search ? <TextInput accessibilityLabel={active.labels.search} placeholder={active.labels.search} value={search} onChangeText={setSearch}
                style={{ color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }} /> : null}
              {choices.length ? choices.map(choice => <Pressable key={choice.id} accessibilityRole="checkbox" aria-checked={chosen.includes(choice.id)}
                onPress={() => setChosen(current => current.includes(choice.id) ? current.filter(id => id !== choice.id) : [...current, choice.id])}
                style={{ flexDirection: 'row', gap: 12, padding: 8 }}>
                <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: ink.text, backgroundColor: chosen.includes(choice.id) ? ink.text : undefined }} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: ink.text }}>{choice.label}</Text>
                  {choice.summary ? <Text style={{ color: ink.secondary }}>{choice.summary}</Text> : null}
                </View>
              </Pressable>) : <Text style={{ color: ink.secondary }}>{active.labels.empty}</Text>}
            </>}
          </ScrollView>
          {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
          {!!failure && active.labels.use_current ? button(active.labels.use_current, () => void refresh()) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 12 }}>
            {button(active.cancel_label, () => setActive(undefined))}
            {button(active.save_label, () => void submit(active), { solid: true, disabled: active.mode === 'move' ? !targetId : !chosen.length })}
          </View>
        </View>
      </View> : <View />}
    </Modal>
  </View>
}

/** Choosing the section a product joins or leaves from its own screen, then writing the membership. Each opening starts unchosen (Dialog.tsx). */
export function TargetPicker({ action, host, ink, cancel, saved }: { action: CatalogListEdit | undefined; host: DashboardHost; ink: CatalogInk; cancel(): void; saved(): Promise<void> }) {
  // A write in flight keeps the picker open against the device's back.
  const busy = useRef(false)
  // A failed write or re-read, held here so the opening on screen shows it even when the one that wrote has since been replaced. A closed
  // picker holds none, so the next opening starts without one.
  const [failure, setFailure] = useState('')
  if (!action && failure) setFailure('')
  return <Modal visible={Boolean(action)} transparent animationType="fade" onRequestClose={() => { if (!busy.current) cancel() }}>
    {() => action ? <TargetChoice action={action} host={host} ink={ink} cancel={cancel} saved={saved} writing={busy} failure={failure} setFailure={setFailure} /> : null}
  </Modal>
}

function TargetChoice({ action, host, ink, cancel, saved, writing, failure, setFailure }: {
  action: CatalogListEdit; host: DashboardHost; ink: CatalogInk; cancel(): void; saved(): Promise<void>; writing: React.RefObject<boolean>
  failure: string; setFailure(failure: string): void
}) {
  const say = useMessage()
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => { writing.current = busy }, [busy])
  // An opening the picker has since replaced (its screen covered and shown again) does not close the one now showing.
  const retired = useRef(false)
  useEffect(() => { retired.current = false; return () => { retired.current = true } }, [])
  async function done() {
    if (!retired.current) cancel()
    await saved()
  }
  async function save() {
    const chosen = action.targets?.find(option => option.id === target)
    if (!action.selected_ids || !chosen || busy) return
    const expected = action.mode === 'add' ? chosen.expected_ids : action.expected_ids
    const selected = action.selected_ids
    const ids = action.mode === 'add' ? [...new Set([...expected, ...selected])] : expected.filter(id => !selected.includes(id))
    setBusy(true)
    setFailure('')
    try { await writeListEdit(host, action, ids, expected, chosen); await done() } catch (cause) { setFailure(say(cause)) } finally { setBusy(false) }
  }
  return <>
    <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: ink.scrim }}>
      <View role="dialog" accessibilityLabel={action.title} accessibilityViewIsModal style={{ gap: 12, padding: 20, borderRadius: 16, backgroundColor: ink.background, maxWidth: 480, width: '100%', alignSelf: 'center' }}>
        <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 20 }}>{action.title}</Text>
        {action.labels.select_target ? <Text style={{ color: ink.text, fontWeight: '500' }}>{action.labels.select_target}</Text> : null}
        {action.targets?.length ? action.targets.map(option => <Pressable key={option.id} accessibilityRole="radio" aria-checked={target === option.id} disabled={busy}
          onPress={() => setTarget(option.id)} style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: target === option.id ? ink.text : ink.border }}>
          <Text style={{ color: ink.text, fontWeight: '600' }}>{option.label}</Text>
          {option.summary ? <Text style={{ color: ink.secondary }}>{option.summary}</Text> : null}
        </Pressable>) : <Text style={{ color: ink.secondary }}>{action.labels.empty}</Text>}
        {!!failure && <Text accessibilityRole="alert" style={{ color: ink.accent }}>{failure}</Text>}
        {!!failure && action.labels.use_current ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => void done().catch((cause: unknown) => setFailure(say(cause)))} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.card }}>
          <Text style={{ color: ink.text }}>{action.labels.use_current}</Text></Pressable> : null}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 12 }}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={cancel} style={{ padding: 12 }}><Text style={{ color: ink.text }}>{action.cancel_label}</Text></Pressable>
          <Pressable accessibilityRole="button" disabled={busy || !target} onPress={() => void save()} style={{ padding: 12, borderRadius: 8, backgroundColor: !target ? ink.disabled_fill : ink.text }}>
            {busy ? <ActivityIndicator /> : <Text style={{ color: !target ? ink.disabled : ink.background }}>{action.save_label}</Text>}</Pressable>
        </View>
      </View>
    </View>
  </>
}
