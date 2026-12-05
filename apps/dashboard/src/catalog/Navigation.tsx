import React from 'react'
import { Pressable, Text, TextInput, View } from 'react-native'
import type { CatalogField } from '../../../../shared/catalog-screen'
import type { CatalogInk } from './ink'

type Kind = 'page_id' | 'path' | 'url'
interface Link { label?: string; target: Partial<Record<Kind, string>> }
interface Group { label: string; children: Link[] }
interface Navigation { header: Array<Link | Group> | null; header_action: Link | null; footer_columns: Array<{ title: string; links: Link[] }> | null }

const KINDS: Kind[] = ['page_id', 'path', 'url']
const isGroup = (item: Link | Group): item is Group => 'children' in item
const kindOf = (link: Link): Kind => KINDS.find(kind => kind in link.target) ?? 'page_id'
const parse = (text: string): Navigation => ({ header: null, header_action: null, footer_columns: null, ...(text ? JSON.parse(text) as Partial<Navigation> : {}) })
const linkValid = (link: Link) => Boolean(link.target[kindOf(link)]?.trim())

/** The stored navigation, or an empty string once every part is automatic again. */
const serialize = (navigation: Navigation) => navigation.header || navigation.header_action || navigation.footer_columns ? JSON.stringify(navigation) : ''

export function navigationValid(text: string) {
  try {
    const navigation = parse(text)
    return (navigation.header?.every(item => isGroup(item) ? Boolean(item.label.trim()) && item.children.length > 0 && item.children.every(linkValid) : linkValid(item)) ?? true)
      && (!navigation.header_action || linkValid(navigation.header_action))
      && (navigation.footer_columns?.every(column => Boolean(column.title.trim()) && column.links.length > 0 && column.links.every(linkValid)) ?? true)
  } catch { return false }
}

/** Returns the stored value with whitespace trimmed, as the settings operation expects it. */
export function navigationValue(text: string): Navigation | null {
  if (!text) return null
  const navigation = parse(text)
  const clean = (link: Link): Link => { const label = link.label?.trim(); const kind = kindOf(link); return { ...(label ? { label } : {}), target: { [kind]: link.target[kind]!.trim() } } }
  return {
    header: navigation.header?.map(item => isGroup(item) ? { label: item.label.trim(), children: item.children.map(clean) } : clean(item)) ?? null,
    header_action: navigation.header_action ? clean(navigation.header_action) : null,
    footer_columns: navigation.footer_columns?.map(column => ({ title: column.title.trim(), links: column.links.map(clean) })) ?? null,
  }
}

function Button({ label, onPress, disabled, ink }: { label: string; onPress(): void; disabled?: boolean; ink: CatalogInk }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} aria-disabled={disabled} disabled={disabled} onPress={onPress}
    style={{ alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border, opacity: disabled ? 0.4 : 1 }}><Text style={{ color: ink.text }}>{label}</Text></Pressable>
}

interface Shared { labels: Record<string, string>; pages: Array<{ id: string; title: string; path: string }>; disabled: boolean; ink: CatalogInk; input: object }
const Context = React.createContext<Shared>(undefined as unknown as Shared)

function Target({ link, set }: { link: Link; set(next: Link): void }) {
  const { labels, pages, disabled, ink, input } = React.useContext(Context)
    const kind = kindOf(link)
    const text = link.target[kind] ?? ''
    return <View style={{ gap: 8 }}>
      <View accessibilityRole="radiogroup" accessibilityLabel={labels.link_to} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {KINDS.map(next => <Pressable key={next} accessibilityRole="radio" accessibilityLabel={next === 'page_id' ? labels.a_page : next === 'path' ? labels.a_path_on_this_site : labels.url} aria-checked={kind === next} disabled={disabled}
          onPress={() => set({ ...link, target: { [next]: '' } })} style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: kind === next ? ink.text : ink.border }}>
          <Text style={{ color: ink.text }}>{next === 'page_id' ? labels.a_page : next === 'path' ? labels.a_path_on_this_site : labels.url}</Text></Pressable>)}
      </View>
      {kind === 'page_id'
        ? <View accessibilityRole="radiogroup" accessibilityLabel={labels.page} style={{ gap: 6 }}>
          {!text ? <Text style={{ color: ink.secondary }}>{labels.choose_a_page}</Text> : null}
          {pages.map(page => <Pressable key={page.id} accessibilityRole="radio" accessibilityLabel={`${page.title} (${page.path})`} aria-checked={text === page.id} disabled={disabled}
            onPress={() => set({ ...link, target: { page_id: page.id } })} style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: text === page.id ? ink.text : ink.border }}>
            <Text style={{ color: ink.text }}>{page.title} ({page.path})</Text></Pressable>)}
        </View>
        : <TextInput accessibilityLabel={kind === 'path' ? labels.path : labels.url} editable={!disabled} placeholder={kind === 'path' ? labels.path_placeholder : labels.url_placeholder} autoCapitalize="none"
          value={text} onChangeText={next => set({ ...link, target: { [kind]: next } })} style={input} />}
    </View>
}
function Move({ index, count, onMove, onRemove }: { index: number; count: number; onMove(direction: -1 | 1): void; onRemove(): void }) {
  const { labels, disabled, ink } = React.useContext(Context)
  return <View style={{ flexDirection: 'row', gap: 6 }}>
    <Button ink={ink} label={labels.move_up} disabled={disabled || index === 0} onPress={() => onMove(-1)} />
    <Button ink={ink} label={labels.move_down} disabled={disabled || index === count - 1} onPress={() => onMove(1)} />
    <Button ink={ink} label={labels.remove} disabled={disabled} onPress={onRemove} />
  </View>
}
function Name({ text, label, set }: { text: string; label: string; set(next: string): void }) {
  const { disabled, input } = React.useContext(Context)
  return <TextInput accessibilityLabel={label} editable={!disabled} placeholder={label} value={text} onChangeText={set} style={input} />
}
function Automatic({ onChoose }: { onChoose(): void }) {
  const { labels, disabled, ink } = React.useContext(Context)
  return <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 14, borderRadius: 12, backgroundColor: ink.card }}>
    <Text style={{ color: ink.text, fontWeight: '500' }}>{labels.automatic}</Text><Button ink={ink} label={labels.edit} disabled={disabled} onPress={onChoose} /></View>
}

/** A site's header links, header button and footer columns: each part is a list the owner edits or leaves automatic. */
export function NavigationControl({ field, value, setValue, disabled, ink }: { field: CatalogField; value: string; setValue(next: string): void; disabled: boolean; ink: CatalogInk }) {
  const { pages, limits, labels } = field.navigation!
  const navigation = parse(value)
  const commit = (next: Navigation) => setValue(serialize(next))
  const input = { color: ink.text, borderColor: ink.border, borderWidth: 1, borderRadius: 8, padding: 12 }
  const blank = (): Link => ({ target: { page_id: '' } })
  const move = <T,>(list: T[], index: number, direction: -1 | 1) => { const to = index + direction; if (to < 0 || to >= list.length) return list; const next = [...list];[next[index], next[to]] = [next[to]!, next[index]!]; return next }

  const card = { gap: 10, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: ink.border } as const
  const heading = (text: string) => <Text accessibilityRole="header" style={{ color: ink.text, fontWeight: '600', fontSize: 16 }}>{text}</Text>
  const { header, header_action: action, footer_columns: columns } = navigation

  return <Context.Provider value={{ labels, pages, disabled, ink, input }}><View testID="navigation-editor" style={{ gap: 28 }}>
    <View style={{ gap: 12 }}>{heading(labels.header_links)}
      {header ? <>
        {header.map((item, index) => <View key={index} style={card}>
          <Name text={item.label ?? ''} label={isGroup(item) ? labels.dropdown_name : labels.link_text} set={next => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...entry, label: next } : entry) })} />
          <Move index={index} count={header.length} onMove={direction => commit({ ...navigation, header: move(header, index, direction) })} onRemove={() => commit({ ...navigation, header: header.filter((_, at) => at !== index) })} />
          {isGroup(item) ? <>
            {item.children.map((child, childIndex) => <View key={childIndex} style={{ gap: 8, paddingLeft: 12, borderLeftWidth: 1, borderLeftColor: ink.border }}>
              <Name text={child.label ?? ''} label={labels.link_text} set={next => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...item, children: item.children.map((link, to) => to === childIndex ? { ...link, label: next } : link) } : entry) })} />
              <Move index={childIndex} count={item.children.length} onMove={direction => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...item, children: move(item.children, childIndex, direction) } : entry) })}
                onRemove={() => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...item, children: item.children.filter((_, to) => to !== childIndex) } : entry) })} />
              <Target link={child} set={next => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...item, children: item.children.map((link, to) => to === childIndex ? next : link) } : entry) })} />
            </View>)}
            <Button ink={ink} label={labels.add_a_link_to_this_dropdown} disabled={disabled || item.children.length >= limits.children}
              onPress={() => commit({ ...navigation, header: header.map((entry, at) => at === index ? { ...item, children: [...item.children, blank()] } : entry) })} />
          </> : <Target link={item} set={next => commit({ ...navigation, header: header.map((entry, at) => at === index ? next : entry) })} />}
        </View>)}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button ink={ink} label={labels.add_link} disabled={disabled || header.length >= limits.header} onPress={() => commit({ ...navigation, header: [...header, blank()] })} />
          <Button ink={ink} label={labels.add_dropdown} disabled={disabled || header.length >= limits.header} onPress={() => commit({ ...navigation, header: [...header, { label: '', children: [blank()] }] })} />
          <Button ink={ink} label={labels.use_automatic_links} disabled={disabled} onPress={() => commit({ ...navigation, header: null })} />
        </View>
      </> : <Automatic onChoose={() => commit({ ...navigation, header: [] })} />}
    </View>

    <View style={{ gap: 12 }}>{heading(labels.header_button)}
      {action ? <View style={card}>
        <Name text={action.label ?? ''} label={labels.button_text} set={next => commit({ ...navigation, header_action: { ...action, label: next } })} />
        <Target link={action} set={next => commit({ ...navigation, header_action: next })} />
        <Button ink={ink} label={labels.use_automatic_button} disabled={disabled} onPress={() => commit({ ...navigation, header_action: null })} />
      </View> : <Automatic onChoose={() => commit({ ...navigation, header_action: blank() })} />}
    </View>

    <View style={{ gap: 12 }}>{heading(labels.footer_columns)}
      {columns ? <>
        {columns.map((column, index) => <View key={index} style={card}>
          <Name text={column.title} label={labels.column_title} set={next => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...entry, title: next } : entry) })} />
          <Move index={index} count={columns.length} onMove={direction => commit({ ...navigation, footer_columns: move(columns, index, direction) })} onRemove={() => commit({ ...navigation, footer_columns: columns.filter((_, at) => at !== index) })} />
          {column.links.map((link, linkIndex) => <View key={linkIndex} style={{ gap: 8, paddingLeft: 12, borderLeftWidth: 1, borderLeftColor: ink.border }}>
            <Name text={link.label ?? ''} label={labels.link_text} set={next => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...column, links: column.links.map((item, to) => to === linkIndex ? { ...item, label: next } : item) } : entry) })} />
            <Move index={linkIndex} count={column.links.length} onMove={direction => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...column, links: move(column.links, linkIndex, direction) } : entry) })}
              onRemove={() => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...column, links: column.links.filter((_, to) => to !== linkIndex) } : entry) })} />
            <Target link={link} set={next => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...column, links: column.links.map((item, to) => to === linkIndex ? next : item) } : entry) })} />
          </View>)}
          <Button ink={ink} label={labels.add_a_link_to_this_column} disabled={disabled || column.links.length >= limits.links}
            onPress={() => commit({ ...navigation, footer_columns: columns.map((entry, at) => at === index ? { ...column, links: [...column.links, blank()] } : entry) })} />
        </View>)}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button ink={ink} label={labels.add_column} disabled={disabled || columns.length >= limits.columns} onPress={() => commit({ ...navigation, footer_columns: [...columns, { title: '', links: [blank()] }] })} />
          <Button ink={ink} label={labels.use_automatic_columns} disabled={disabled} onPress={() => commit({ ...navigation, footer_columns: null })} />
        </View>
      </> : <Automatic onChoose={() => commit({ ...navigation, footer_columns: [] })} />}
    </View>
  </View></Context.Provider>
}
