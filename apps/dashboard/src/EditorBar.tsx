import React, { useRef, useState, type ReactNode } from 'react'
import { Platform, Pressable, View } from 'react-native'
import { Text } from './Typography'
import { Button } from './agreement/ui'
import { Picture } from './Picture'
import { AnchoredMenu } from './MenuPopover'
import { TextStep } from './SaveBar'
import { useAt } from './shell/breakpoints'
import type { BlockControls, FormCommit } from './host'
import type { CatalogScreenDocument } from '../../../shared/catalog-screen'
import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Ink = DashboardPresentation['light']

/** A press that leaves the keyboard in the writing: the browser would otherwise move it to the button, and off the block the button acts on. */
const keepsFocus = Platform.OS === 'web' ? { onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() } as object : {}

/** A square tool: its picture is its only face, so its name is read to a screen reader; filled while it is the main one or what it opens is open. */
function Tool({ ink, icon, label, onPress, filled, pressed, expanded, disabled, testID }: { ink: Ink; icon: string; label: string; onPress?(): void; filled?: boolean; pressed?: boolean; expanded?: boolean; disabled?: boolean; testID?: string }) {
  const off = disabled || !onPress
  return <Pressable accessibilityRole="button" accessibilityLabel={label} testID={testID} aria-pressed={pressed} aria-expanded={expanded} disabled={off} aria-disabled={off} onPress={onPress} {...keepsFocus}
    style={({ hovered }: { hovered?: boolean }) => ({ width: 38, height: 38, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: filled ? off ? ink.disabled_fill : ink.text : pressed || hovered && !off ? ink.muted : undefined })}>
    <Picture name={icon} size={20} color={off ? ink.disabled : filled ? ink.background : ink.text} /></Pressable>
}

/** The bar over a screen that is only writing: what leaves it, adds to it, saves it and opens what is about it. */
export function EditorBar({ ink, bar, commit, back, open, settingsOpen, closeSettings }: { ink: Ink; bar: CatalogScreenDocument['editor_bar']; commit: FormCommit | undefined
  back: ReactNode; open(to: string): void; settingsOpen: boolean; closeSettings(): void }) {
  const at = useAt()
  const editor = commit?.editor
  const wide = { display: at('lg', 'none' as const, 'flex' as const) }
  return <View style={{ zIndex: 2, minHeight: 64, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 6, padding: 12, borderBottomWidth: 1, borderBottomColor: ink.border, backgroundColor: ink.background }}>
    {back}
    {/* Until the article is read the bar holds its way out alone. */}
    {bar ? <>
      <Tool ink={ink} icon="i-lucide-plus" label={bar.insert_label} testID="editor-insert" filled onPress={editor?.insert} />
      <View style={{ ...wide, flexDirection: 'row', gap: 6 }}>
        <Tool ink={ink} icon="i-lucide-undo-2" label={bar.undo_label} testID="editor-undo" onPress={editor?.undo} />
        <Tool ink={ink} icon="i-lucide-redo-2" label={bar.redo_label} testID="editor-redo" onPress={editor?.redo} />
      </View>
      <View aria-hidden style={{ ...wide, flex: 1, minWidth: 0, alignItems: 'center' }}>
        <View style={{ width: '100%', maxWidth: 400, height: 38, borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: ink.muted }}>
          <Text numberOfLines={1} style={{ color: ink.text, fontSize: 14, lineHeight: 20, textAlign: 'center' }}>{`${editor?.title.trim() || bar.untitled_label} · ${bar.kind_label}`}</Text>
        </View>
      </View>
      <View style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {commit ? bar.publish ? <View style={{ paddingHorizontal: 8, opacity: commit.disabled || commit.busy ? 0.5 : 1 }}><TextStep testID="catalog-save" ink={ink} label={commit.label} disabled={commit.disabled || commit.busy} onPress={commit.run} /></View>
          : <Button testID="catalog-save" ink={ink} primary label={commit.label} disabled={commit.disabled} busy={commit.busy} onPress={commit.run} /> : null}
        {bar.preview ? <View style={wide}><Tool ink={ink} icon="i-lucide-eye" label={bar.preview.label} testID="editor-preview" onPress={() => open(bar.preview!.to)} /></View> : null}
        <Tool ink={ink} icon="i-lucide-panel-right" label={bar.settings.label} testID="editor-settings" filled={settingsOpen} expanded={settingsOpen} disabled={commit?.busy}
          onPress={settingsOpen ? closeSettings : editor && (() => editor.open(bar.settings.to))} />
        {bar.publish ? <Button testID="catalog-publish" ink={ink} primary label={bar.publish.label} disabled={!editor || commit.busy} onPress={() => editor?.open(bar.publish!.to)} /> : null}
      </View>
    </> : null}
  </View>
}

/** What can be done to the chosen block: across the screen under the bar on a phone, or `floating` over the block where there is room. */
export function BlockToolbar({ ink, controls, floating }: { ink: Ink; controls: BlockControls; floating?: boolean }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<React.ComponentRef<typeof View>>(null)
  // On the web the keyboard is back in the block before the choice is run on it.
  const chosen = useRef<string>(undefined)
  const { labels, marks, run } = controls
  const rule = <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: ink.border, marginHorizontal: floating ? 4 : 0 }} />
  const group = { flexDirection: 'row' as const, flexGrow: floating ? 0 : 1, justifyContent: 'space-around' as const, alignItems: 'center' as const }
  return <View role="toolbar" aria-label={controls.label} testID={floating ? 'block-toolbar-floating' : 'block-toolbar'} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: ink.background,
    ...floating ? { alignSelf: 'flex-start', height: 46, paddingHorizontal: 4, borderWidth: 1, borderColor: ink.border, borderRadius: 8, shadowColor: ink.shadow, shadowOpacity: 0.1, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4 }
      : { height: 48, borderBottomWidth: 1, borderBottomColor: ink.border } }}>
    <View style={group}>
      {floating ? null : <View accessibilityLabel={controls.label} style={{ width: 38, alignItems: 'center' }}><Picture name={controls.icon} size={20} color={ink.text} /></View>}
      <Tool ink={ink} icon="i-lucide-chevron-up" label={labels.move_up} onPress={controls.up} />
      <Tool ink={ink} icon="i-lucide-chevron-down" label={labels.move_down} onPress={controls.down} />
    </View>
    {marks ? <>{rule}<View style={group}>
      <Tool ink={ink} icon="i-lucide-bold" label={labels.bold} pressed={marks.bold} onPress={() => run('bold')} />
      <Tool ink={ink} icon="i-lucide-italic" label={labels.italic} pressed={marks.italic} onPress={() => run('italic')} />
      <Tool ink={ink} icon="i-lucide-link" label={labels.link} pressed={marks.link} onPress={() => run('link')} />
    </View></> : null}
    {rule}
    <View style={{ ...group, flexGrow: floating || marks ? 0 : 1, paddingHorizontal: floating ? 0 : 12 }}>
      <View ref={anchor} collapsable={false}><Tool ink={ink} icon="i-lucide-ellipsis" label={labels.more} testID="block-more" expanded={open} onPress={() => setOpen(true)} /></View>
      <AnchoredMenu anchor={anchor} open={open} close={() => setOpen(false)} ink={ink} choices={controls.menu} testID="block-menu"
        choose={choice => { setOpen(false); if (Platform.OS === 'web') chosen.current = choice.id; else run(choice.id) }} dismissed={() => { const id = chosen.current; chosen.current = undefined; if (id) run(id) }} />
    </View>
  </View>
}
