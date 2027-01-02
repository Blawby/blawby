import React, { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Image, Keyboard, Platform, Pressable, View, type TextStyle } from 'react-native'
import { Text } from '../Typography'
import { Picture } from '../Picture'
import { Button } from '../agreement/ui'
import { BlockToolbar } from '../EditorBar'
import { DateTimeField, dateKind } from '../DateTimeField'
import { DocumentSheet } from '../DocumentSheet'
import { IconButton, OutlineButton, TextField, type Problem } from '../FormControls'
import { Plus, X } from '../Glyphs'
import { ARTICLE_INSERTS, addTextAfter, blockProblem, blockText, duplicateBlock, insertBlock, isEmptyText, isTextBlock, isTextShape, markdownData, mergeUp, moveBlock, parseArticleBlocks, removeBlock, splitBlock, type ArticleBlock, type ArticleInsert } from '../../../../shared/article-blocks'
import { markdownContainsHtml } from '../../../../shared/markdown-editor-mode'
import type { CatalogField } from '../../../../shared/catalog-screen'
import { errorFromTelemetry } from '../../../../shared/error-telemetry'
import { mediaStillUrl } from '../../../../shared/media-placement-contract'
import { videoClock, videoUploadDate, youTubeThumbnailUrl, youTubeVideoId } from '../../../../shared/youtube-video'
import type { BlockControls, DashboardHost, EditorControls } from '../host'
import { useAt } from '../shell/breakpoints'
import { EditorBoundary } from './EditorBoundary'
import type { CatalogInk } from './ink'
import { LibraryButton, uploadChoice, VideoMark, type LibraryChoice } from './MediaLibrary'
import RichText from './RichText'
import type { TextCommand, TextMarks } from './RichText.dom'

const web = Platform.OS === 'web'
const keyOf = (block: ArticleBlock) => block.key ?? block.id!
/** What a step back or forward returns to. */
type Moment = { value: string; title: string }
/** Changes of one kind this close together are one step back. */
const ONE_CHANGE_MS = 1000

/** A kind of block the writer can add: its picture over its name, three to a row. */
function InsertTile({ ink, icon, label, onPress }: { ink: CatalogInk; icon: string; label: string; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ hovered }: { hovered?: boolean }) => ({ width: '33.333%', minHeight: 76, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 10, borderRadius: 8, backgroundColor: hovered ? ink.muted : undefined })}>
    <Picture name={icon} size={24} color={ink.text} /><Text style={{ color: ink.text, fontSize: 13, lineHeight: 17, fontWeight: '500', textAlign: 'center' }}>{label}</Text></Pressable>
}

/** An article written where it is read: its title and its blocks as they read on the page, each edited in place. */
export default function ArticleCanvas({ field, value, title, change, controls, during, host, disabled, source, problem, refused, ink, failed }: {
  field: CatalogField & { article_blocks: NonNullable<CatalogField['article_blocks']>; upload: NonNullable<CatalogField['upload']> }
  value: string; title: { value: string; change(next: string): void; problem?: Problem }; change(next: string): void; host: DashboardHost; disabled: boolean
  /** Tells the bar over the page what it can do here. */
  controls(next: EditorControls | undefined): void
  /** Runs an upload the article's save waits for. */
  during(run: () => Promise<void>): Promise<void>
  /** The blocks edited as their Markdown source, by key: what the rich editor cannot keep. */
  source: { keys: ReadonlySet<string>; add(key: string): void }
  problem?: Problem
  /** The block a save was refused for, as it was sent, and why. */
  refused?: { key: string; sent: string; message: string }
  ink: CatalogInk; failed(cause: unknown): void
}) {
  const canvas = field.article_blocks
  const { labels } = canvas
  const at = useAt()
  const blocks = parseArticleBlocks(value)
  // The blocks as last changed, so two changes in one turn (a word typed as a block is moved) both land.
  const latest = useRef(blocks)
  const [, redraw] = useState(0)
  const [selected, setSelected] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [uploading, setUploading] = useState<string>()
  const [marks, setMarks] = useState<Record<string, TextMarks>>({})
  const [run, setRun] = useState<{ key: string; n: number; command: TextCommand | 'caret' | 'blur'; at?: number }>()
  const runs = useRef(0)
  const sections = useRef(new Map<string, React.ComponentRef<typeof View>>())
  // What takes the keyboard once it is drawn: a block that moved, the one beside a block that was added to or removed, or one of a block's steps.
  const wanted = useRef<{ key: string; step?: number; caret?: number }>(undefined)
  const chosen = useRef<ArticleInsert>(undefined)

  // Steps back and forward. A value from outside (the article as it was saved, or as someone else changed it) starts them again.
  const past = useRef<Moment[]>([]), future = useRef<Moment[]>([])
  const own = useRef(value)
  const last = useRef<{ kind: string; time: number }>(undefined)
  useLayoutEffect(() => {
    latest.current = parseArticleBlocks(value)
    if (value === own.current) return
    own.current = value; past.current = []; future.current = []; last.current = undefined
    redraw(count => count + 1)
  }, [value])
  /** `kind` joins a run of changes, as the letters of a word, into one step. */
  function remember(kind?: string) {
    const now = Date.now()
    if (!kind || last.current?.kind !== kind || now - last.current.time > ONE_CHANGE_MS) past.current.push({ value: own.current, title: title.value })
    last.current = kind ? { kind, time: now } : undefined
    future.current = []
  }
  function travel(from: Moment[], to: Moment[]) {
    const moment = from.pop()
    if (!moment) return
    to.push({ value: own.current, title: title.value })
    last.current = undefined
    setRun(undefined)
    own.current = moment.value
    latest.current = parseArticleBlocks(moment.value)
    if (moment.title !== title.value) title.change(moment.title)
    change(moment.value)
    redraw(count => count + 1)
  }

  useEffect(() => {
    const target = wanted.current
    if (!target || !web) return
    const section = sections.current.get(target.key) as unknown as HTMLElement | undefined
    const caret = section?.querySelector<HTMLElement>(target.step === undefined ? '[contenteditable="true"], textarea, input' : `[data-testid="article-step-${target.step}"]`) ?? section
    if (!caret) return
    wanted.current = undefined
    caret.focus()
    if (caret instanceof HTMLTextAreaElement) caret.setSelectionRange(target.caret ?? caret.value.length, target.caret ?? caret.value.length)
  })
  const show = (key: string) => { if (web) (sections.current.get(key) as unknown as HTMLElement | undefined)?.scrollIntoView({ block: 'center' }) }
  useEffect(() => { if (refused) show(refused.key) }, [refused])

  // The tools' row moves from over one block to over another: the page scrolls by as much, so the block pressed stays under the pointer.
  const held = useRef<{ body: Element; top: number }>(undefined)
  function choose(key: string) {
    const body = web && key !== selected ? (sections.current.get(key) as unknown as HTMLElement | undefined)?.querySelector('[data-testid="article-block-body"]') : undefined
    if (body && !held.current) held.current = { body, top: body.getBoundingClientRect().top }
    setSelected(key)
  }
  useLayoutEffect(() => {
    const before = held.current
    held.current = undefined
    if (!before) return
    const moved = before.body.getBoundingClientRect().top - before.top
    let scroller = before.body.parentElement
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (moved && scroller) scroller.scrollTop += moved
  }, [selected])

  const indexOf = (key: string | undefined) => latest.current.findIndex(block => keyOf(block) === key)
  const rich = (block: ArticleBlock) => block.type === 'markdown' && !source.keys.has(keyOf(block)) && (block.data.editor_mode !== 'source' || markdownContainsHtml(blockText(block)))
  function focusOn(block: ArticleBlock | undefined, caret = 1) {
    if (!block) return
    const key = keyOf(block)
    if (web) wanted.current = { key }
    else if (rich(block)) {
      if (Platform.OS === 'ios') Keyboard.dismiss()
      tell(key, 'caret', caret)
    }
    setSelected(key)
    redraw(count => count + 1)
  }
  function apply(next: ArticleBlock[], kind?: string) {
    remember(kind)
    latest.current = next
    own.current = JSON.stringify(next)
    change(own.current)
  }
  const update = (key: string, edit: (block: ArticleBlock) => ArticleBlock, kind?: string) => apply(latest.current.map(block => keyOf(block) === key ? edit(block) : block), kind)
  const setData = (key: string, data: Record<string, unknown>) => update(key, block => ({ ...block, data: { ...block.data, ...data } }), `${key} ${Object.keys(data).join()}`)
  function write(key: string, markdown: string) {
    const data = markdownData(markdown)
    // The block turns into its source field, and the writer goes on typing in it.
    if (data.editor_mode === 'source') wanted.current = { key }
    setData(key, data)
  }
  function move(key: string, direction: -1 | 1) {
    wanted.current = { key }
    apply(moveBlock(latest.current, indexOf(key), direction))
  }
  function remove(key: string, direction: 'back' | 'forward') {
    const index = indexOf(key)
    if (isTextBlock(latest.current[index]) && !latest.current[index + (direction === 'back' ? -1 : 1)] && isEmptyText(latest.current[index])) return
    const next = removeBlock(latest.current, index)
    apply(next)
    const target = direction === 'back' ? Math.max(0, index - 1) : Math.min(index, next.length - 1)
    focusOn(next[target], target < index ? -1 : 1)
  }
  function tell(key: string, command: TextCommand | 'caret' | 'blur', at?: number) { setRun({ key, n: ++runs.current, command, at }) }
  /** The keyboard at one end of a text block runs it on into the text beside it, the cursor staying between the two; beside anything else it goes to that block. `at` is the cursor's place in the text it ends up in. */
  function join(key: string, direction: 'back' | 'forward', at: number) {
    const index = indexOf(key), beside = latest.current[index + (direction === 'back' ? -1 : 1)]
    if (!beside) return
    if (isEmptyText(beside)) { apply(removeBlock(latest.current, indexOf(keyOf(beside)))); return }
    const later = direction === 'back' ? index : index + 1
    const above = latest.current[later - 1]!, next = mergeUp(latest.current, later)
    if (!next) { focusOn(beside, direction === 'back' ? -1 : 1); return }
    apply(next)
    focusOn(next[later - 1])
    if (above.type === 'heading') wanted.current = { key: keyOf(above), caret: blockText(above).length }
    else tell(keyOf(above), 'caret', at)
  }
  /** Puts a block after the chosen one, or at the end of the article: in place of an empty line. */
  function insert(type: ArticleInsert) {
    const found = indexOf(selected), index = found < 0 ? latest.current.length - 1 : found
    const current = latest.current[index]
    const empty = isEmptyText(current)
    if (type === 'paragraph' && current && empty && rich(current)) return focusOn(current)
    const next = insertBlock(latest.current, index, type)
    const added = next[empty ? index : index + 1]!
    apply(next)
    focusOn(added)
    if (isTextShape(type) && type !== 'paragraph') tell(keyOf(added), type)
  }
  function split(key: string, type: ArticleInsert, before: string, after: string) {
    const index = indexOf(key)
    const next = splitBlock(latest.current, index, type, before, after)
    apply(next)
    focusOn(next[before.trim() ? index + 1 : index])
  }

  const inserts = canvas.insert_groups.flatMap(group => group.inserts)
  function blockControls(): BlockControls | undefined {
    const index = blocks.findIndex(block => keyOf(block) === selected), block = blocks[index]
    if (!block || disabled) return undefined
    const key = keyOf(block), text = rich(block), words = canvas.rich_text
    const kind = inserts.find(entry => entry.value === (block.type === 'markdown' ? 'paragraph' : block.type))
    const turn = (id: TextCommand, label: string, icon: string) => ({ id, label, icon, group: labels.turn_into })
    const paragraph = inserts.find(entry => entry.value === 'paragraph')!
    return { label: kind?.label ?? canvas.block_labels[block.type] ?? block.type, icon: kind?.icon ?? 'i-lucide-text',
      ...index > 0 && { up: () => move(key, -1) }, ...index < blocks.length - 1 && { down: () => move(key, 1) },
      ...text && { marks: marks[key] ?? { bold: false, italic: false, link: false } },
      menu: [
        ...text ? [turn('paragraph', paragraph.label, paragraph.icon)] : [],
        ...text || block.type === 'heading' ? [turn('heading_2', words.heading_2, 'i-lucide-heading-2'), turn('heading_3', words.heading_3, 'i-lucide-heading-3')] : [],
        ...text ? [turn('quote', words.quote, 'i-lucide-quote'), turn('bulleted_list', words.bulleted_list, 'i-lucide-list'), turn('numbered_list', words.numbered_list, 'i-lucide-list-ordered')] : [],
        { id: 'duplicate', label: labels.duplicate, icon: 'i-lucide-copy' },
        { id: 'remove', label: labels.remove_block, icon: 'i-lucide-trash-2' },
      ],
      run: command => {
        if (command === 'remove') remove(key, index === 0 ? 'forward' : 'back')
        else if (command === 'duplicate') { const next = duplicateBlock(latest.current, indexOf(key)); apply(next); focusOn(next[indexOf(key) + 1]) }
        else if (block.type === 'heading') update(key, current => ({ ...current, level: command === 'heading_2' ? 2 : 3 }))
        else tell(key, command as TextCommand)
      },
      labels: { move_up: labels.move_up, move_down: labels.move_down, bold: words.bold, italic: words.italic, link: words.link, more: labels.more } }
  }
  const block = blockControls()
  function openBlockPicker() {
    if (!web) {
      // The old editor must release the keyboard before a new paragraph starts loading.
      Keyboard.dismiss()
      if (selected) tell(selected, 'blur')
    }
    setAdding(true)
  }
  const offered: EditorControls = disabled ? {} : { insert: openBlockPicker, ...past.current.length && { undo: () => travel(past.current, future.current) }, ...future.current.length && { redo: () => travel(future.current, past.current) }, block }
  // The bar is told again only when what it draws changes; what it runs is always the latest.
  const live = useRef(offered)
  live.current = offered
  const drawn = JSON.stringify([Boolean(offered.insert), Boolean(offered.undo), Boolean(offered.redo), block && [selected, Boolean(block.up), Boolean(block.down), block]])
  useEffect(() => {
    controls({ ...offered.insert && { insert: () => live.current.insert?.() }, ...offered.undo && { undo: () => live.current.undo?.() }, ...offered.redo && { redo: () => live.current.redo?.() },
      ...block && { block: { ...block, ...block.up && { up: () => live.current.block?.up?.() }, ...block.down && { down: () => live.current.block?.down?.() }, run: command => live.current.block?.run(command) } } })
  }, [drawn])
  useEffect(() => () => controls(undefined), [])

  const muted: TextStyle = { color: ink.secondary, fontSize: 14, lineHeight: 20 }
  const frame = { gap: 8, borderWidth: 1, borderColor: ink.border, borderRadius: 12, padding: 16 }
  /** Words typed where they read: no box, only the text. */
  const words = (key: string, name: string, block: ArticleBlock, label: string, { style, url, lines, placeholder = label }: { style?: TextStyle; url?: boolean; lines?: boolean; placeholder?: string } = {}) => <TextField ink={ink} frame="plain" accessibilityLabel={label}
    placeholder={placeholder} value={String(block.data[name] ?? '')} editable={!disabled} multiline={!url} rows={1} inputMode={url ? 'url' : undefined} autoCapitalize={url ? 'none' : undefined}
    onChangeText={next => setData(key, { [name]: (lines || url ? next : next.replace(/[\r\n]+/g, ' ')) || null })} style={{ paddingHorizontal: 0, paddingVertical: 2, minHeight: 28, borderBottomWidth: 0, fontSize: 16, lineHeight: 24, ...style }} />
  const strong: TextStyle = { fontWeight: '600' }
  const caption = (key: string, block: ArticleBlock) => selected === key || block.data.caption ? words(key, 'caption', block, labels.caption, { style: { ...muted, textAlign: 'center' } }) : null

  const upload = { ...field.upload, label: field.upload.choose_label, unavailable: field.upload.unavailable_label!, failed: field.upload.unverified_label!, notReady: labels.photo_not_ready }
  async function send(key: string, pick: (choice: LibraryChoice) => void) {
    setUploading(key)
    try {
      const choice = await uploadChoice(host, field.upload.path, upload)
      if (choice) pick(choice)
    } catch (cause) { failed(cause) } finally { setUploading(undefined) }
  }
  const photoSteps = (key: string, primary: boolean, pick: (choice: LibraryChoice) => void) => <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
    <Button ink={ink} primary={primary} label={labels.upload} disabled={disabled} busy={uploading === key} onPress={() => { void during(() => send(key, pick)) }} />
    <LibraryButton host={host} uploadPath={field.upload.path} accept="image" disabled={disabled || uploading === key} ink={ink} pick={pick} label={labels.media_library} upload={upload} during={during} />
  </View>
  const photoBox = (key: string, type: 'image' | 'gallery', pick: (choice: LibraryChoice) => void) => { const kind = inserts.find(entry => entry.value === type)!
    return <View style={{ gap: 12, borderWidth: 1.5, borderStyle: 'dashed', borderColor: ink.field_border, borderRadius: 12, padding: 20 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Picture name={kind.icon} size={20} color={ink.text} /><Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600' }}>{kind.label}</Text></View>
      <Text style={{ color: ink.secondary, fontSize: 15, lineHeight: 22 }}>{labels.photo_detail}</Text>
      {photoSteps(key, true, pick)}
    </View> }

  function content(block: ArticleBlock) {
    const key = keyOf(block), active = selected === key && !disabled
    if (block.type === 'markdown') {
      const written = blockText(block)
      if (!rich(block)) return <TextField ink={ink} accessibilityLabel={field.label} placeholder={canvas.placeholder} value={written} editable={!disabled} multiline rows={3} frame="plain"
        onChangeText={next => setData(key, markdownData(next, 'source'))} style={{ paddingHorizontal: 0, borderBottomWidth: 0, fontSize: 16, lineHeight: 28 }} />
      return <EditorBoundary failed={failed}><Suspense fallback={<ActivityIndicator color={ink.text} style={{ minHeight: 28 }} />}>
        <RichText label={field.label} canvas formatHtml={markdownContainsHtml(written)} invalid={false} required={false} value={written} placeholder={canvas.placeholder} editable={!disabled} labels={canvas.rich_text}
          ink={{ text: ink.text, secondary: ink.secondary, border: ink.border, accent: ink.accent, muted: ink.muted, card: ink.card }}
          inserts={slashInserts} run={run?.key === key ? { n: run.n, command: run.command, at: run.at } : undefined} onMarks={async next => setMarks(current => ({ ...current, [key]: next }))}
          onChange={async next => write(key, next)} onSplit={async (type, before, after) => split(key, type, before, after)}
          onBlockKey={async (pressed, at) => { if (pressed === 'up' || pressed === 'down') move(key, pressed === 'up' ? -1 : 1); else if (at === undefined) remove(key, pressed); else join(key, pressed, at) }}
          onFocusChange={async focused => { if (focused) choose(key) }}
          onSource={async () => source.add(key)} onFailure={async cause => failed(errorFromTelemetry(cause))} />
      </Suspense></EditorBoundary>
    }
    if (block.type === 'heading') return <TextField ink={ink} accessibilityLabel={canvas.block_labels.heading} placeholder={canvas.block_labels.heading} value={blockText(block)} editable={!disabled} multiline rows={1} frame="plain" submitBehavior="submit"
      onSubmitEditing={() => { const next = addTextAfter(latest.current, indexOf(key)); apply(next); focusOn(next[indexOf(key) + 1]) }}
      onKeyPress={event => {
        const { key: pressed, metaKey, ctrlKey, shiftKey, altKey } = event.nativeEvent as unknown as KeyboardEvent
        if ((metaKey || ctrlKey) && shiftKey) { if (pressed !== 'ArrowUp' && pressed !== 'ArrowDown') return; event.preventDefault(); move(key, pressed === 'ArrowUp' ? -1 : 1) }
        else if (!metaKey && !ctrlKey && !altKey && isEmptyText(block) && (pressed === 'Backspace' || pressed === 'Delete')) { event.preventDefault(); remove(key, pressed === 'Backspace' ? 'back' : 'forward') }
        else if (web && !metaKey && !ctrlKey && !altKey) {
          const { selectionStart, selectionEnd, value: heading } = event.target as unknown as HTMLTextAreaElement
          if (selectionStart !== selectionEnd) return
          if (pressed === 'Backspace' && selectionStart === 0) { event.preventDefault(); join(key, 'back', -heading.length - 1) }
          else if (pressed === 'Delete' && selectionStart === heading.length) { event.preventDefault(); join(key, 'forward', 0) }
        }
      }}
      onChangeText={next => setData(key, { text: next.replace(/[\r\n]+/g, ' ') })} style={{ paddingHorizontal: 0, paddingVertical: 4, minHeight: 40, borderBottomWidth: 0, fontWeight: '600', ...block.level === 3 ? { fontSize: 20, lineHeight: 28 } : { fontSize: 24, lineHeight: 32 } }} />
    if (block.type === 'image') {
      const picture = block.media?.find(item => item.slot === 'media')
      const url = picture && (mediaStillUrl(picture as Parameters<typeof mediaStillUrl>[0]) ?? picture.thumbnail_url ?? picture.public_url)
      const set = (next: ArticleBlock['media']) => update(key, current => ({ ...current, media: [...(current.media ?? []).filter(item => item.slot !== 'media'), ...next ?? []] }))
      const pick = (choice: LibraryChoice) => set([{ asset_id: choice.asset_id, slot: 'media', public_url: choice.public_url, thumbnail_url: choice.url, kind: 'image' }])
      if (!picture) return photoBox(key, 'image', pick)
      return <View style={{ gap: 12 }}>
        <View>
          {url ? <Image source={{ uri: url }} accessibilityLabel={canvas.block_labels.image} resizeMode="contain" style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 12 }} />
            : <View style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}><Text style={muted}>{labels.photo_not_ready}</Text></View>}
          {picture.kind === 'video' ? <VideoMark ink={ink} /> : null}
          {active ? <View style={{ position: 'absolute', top: 8, right: 8 }}><IconButton icon={X} soft label={labels.remove_image} onPress={() => set([])} ink={ink} /></View> : null}
        </View>
        {caption(key, block)}
        {active ? photoSteps(key, false, pick) : null}
      </View>
    }
    if (block.type === 'video') {
      const id = youTubeVideoId(block.data.url)
      const dated = Boolean(videoUploadDate(block.data.upload_date))
      return <View style={{ gap: 8 }}>
        {id ? <View>
          <Image source={{ uri: youTubeThumbnailUrl(id) }} accessibilityLabel={String(block.data.title ?? '') || canvas.block_labels.video} resizeMode="cover" style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 12 }} />
          <VideoMark ink={ink} />
        </View> : <View style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: ink.muted }}><Text style={muted}>{labels.paste_video}</Text></View>}
        {active || blockProblem(block) ? <>
          <TextField ink={ink} accessibilityLabel={labels.video_link} placeholder={labels.video_link} value={String(block.data.url ?? '')} editable={!disabled} inputMode="url" autoCapitalize="none" onChangeText={next => setData(key, { url: next || null })} />
          <TextField ink={ink} accessibilityLabel={labels.video_title} placeholder={labels.video_title} value={String(block.data.title ?? '')} editable={!disabled} onChangeText={next => setData(key, { title: next || null })} />
          <DateTimeField {...dateKind('date', canvas.today)} label={labels.upload_date} placeholder={labels.upload_date} value={videoUploadDate(block.data.upload_date)?.slice(0, 10) ?? ''} setValue={next => setData(key, { upload_date: next || null })}
            disabled={disabled} optional clearable ink={ink} />
          {dated ? null : <Text style={muted}>{labels.upload_date_notice}</Text>}
          <TextField ink={ink} accessibilityLabel={labels.duration} placeholder="12:30" value={videoClock(block.data.duration)} editable={!disabled} onChangeText={next => setData(key, { duration: next || null })} />
        </> : null}
        {caption(key, block)}
      </View>
    }
    if (block.type === 'faq') return <View style={{ gap: 4, borderRadius: 12, padding: 16, backgroundColor: ink.muted }}>
      <Text style={{ color: ink.text, fontSize: 16, lineHeight: 24, fontWeight: '600' }}>{labels.faq_title}</Text><Text style={muted}>{labels.faq_detail}</Text></View>
    if (block.type === 'how_to') {
      const steps = block.data.steps as Array<{ name: string; text?: string | null }>
      const setSteps = (next: typeof steps, focus?: number) => {
        apply(latest.current.map(current => keyOf(current) === key ? { ...current, data: { ...current.data, steps: next } } : current))
        if (focus !== undefined) wanted.current = { key, step: focus }
      }
      const step = (at: number, edit: Partial<typeof steps[number]>) => update(key, current => ({ ...current, data: { ...current.data, steps: (current.data.steps as typeof steps).map((entry, position) => position === at ? { ...entry, ...edit } : entry) } }), `${key} step ${at} ${Object.keys(edit).join()}`)
      const drop = (at: number) => setSteps(steps.filter((_, position) => position !== at), Math.max(0, at - 1))
      const plain = { paddingHorizontal: 0, paddingVertical: 0, minHeight: 28, borderBottomWidth: 0, fontSize: 16, lineHeight: 28 }
      return <View style={{ gap: 12 }}>
        {steps.map((entry, at) => <View key={at} style={{ flexDirection: 'row', gap: 8 }}>
          <Text style={{ width: 24, color: ink.text, fontSize: 16, lineHeight: 28, fontWeight: '600' }}>{at + 1}.</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            <TextField testID={`article-step-${at}`} ink={ink} frame="plain" accessibilityLabel={labels.step_name} placeholder={labels.step_name} value={entry.name} editable={!disabled} multiline rows={1} submitBehavior="submit"
              onSubmitEditing={() => setSteps([...steps.slice(0, at + 1), { name: '', text: '' }, ...steps.slice(at + 1)], at + 1)}
              onKeyPress={event => { if (event.nativeEvent.key === 'Backspace' && !entry.name && !entry.text && steps.length > 1) { event.preventDefault(); drop(at) } }}
              onChangeText={name => step(at, { name: name.replace(/[\r\n]+/g, ' ') })} style={{ ...plain, fontWeight: '600' }} />
            {active || entry.text ? <TextField ink={ink} frame="plain" accessibilityLabel={labels.step_text_label} placeholder={labels.step_text} value={entry.text ?? ''} editable={!disabled} multiline rows={1} onChangeText={next => step(at, { text: next })}
              style={{ ...plain, color: ink.secondary }} /> : null}
          </View>
          {active && steps.length > 1 ? <IconButton icon={X} label={labels.remove_step} onPress={() => drop(at)} ink={ink} /> : null}
        </View>)}
        {active ? <View style={{ paddingLeft: 32 }}><OutlineButton icon={Plus} label={labels.add_step} onPress={() => setSteps([...steps, { name: '', text: '' }], steps.length)} ink={ink} /></View> : null}
      </View>
    }
    if (block.type === 'subscribe') return <View style={frame}>
      {canvas.subscribe_fields.map((entry, at) => <View key={entry.key}>{words(key, entry.key, block, entry.label, { style: at ? undefined : strong })}</View>)}
    </View>
    if (block.type === 'cta') return <View style={frame}>
      {words(key, 'title', block, labels.cta_title, { style: { ...strong, fontSize: 20, lineHeight: 28 } })}
      {words(key, 'description', block, labels.cta_detail, { lines: true, style: { color: ink.secondary } })}
      <View style={{ alignSelf: 'flex-start', width: 240, maxWidth: '100%', borderWidth: 1, borderColor: ink.text, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 4 }}>{words(key, 'label', block, labels.button_text, { style: { ...strong, textAlign: 'center' } })}</View>
      {active || blockProblem(block) ? words(key, 'url', block, labels.button_link, { url: true, style: muted }) : null}
    </View>
    if (block.type === 'transcript') return <View style={frame}>
      {words(key, 'label', block, labels.transcript_name, { style: strong, placeholder: canvas.transcript_label })}
      {words(key, 'markdown', block, labels.transcript_text, { lines: true })}
    </View>
    if (block.type === 'divider') return <View style={{ height: 1, marginVertical: 12, backgroundColor: ink.border }} />
    if (block.type === 'callout') return <View style={{ borderRadius: 12, padding: 16, backgroundColor: ink.muted }}>
      {words(key, 'title', block, labels.callout_title, { style: strong })}
      {words(key, 'body', block, labels.callout_body, { lines: true })}
    </View>
    if (block.type === 'gallery') {
      const photos = (block.media ?? []).filter(item => item.slot === 'gallery')
      // The gallery may have changed while a photo uploaded.
      const pick = (choice: LibraryChoice) => update(key, current => current.media?.some(item => item.slot === 'gallery' && item.asset_id === choice.asset_id) ? current
        : { ...current, media: [...current.media ?? [], { asset_id: choice.asset_id, slot: 'gallery', public_url: choice.public_url, thumbnail_url: choice.url, kind: 'image' }] })
      if (!photos.length) return photoBox(key, 'gallery', pick)
      return <View style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {photos.map(item => { const url = item.public_url ?? item.thumbnail_url
            return <View key={item.asset_id} style={{ flexGrow: 1, flexBasis: '40%' }}>
              {url ? <Image source={{ uri: url }} accessibilityLabel={canvas.block_labels.gallery} resizeMode="cover" style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 8 }} /> : <View style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 8, backgroundColor: ink.muted }} />}
              {active ? <View style={{ position: 'absolute', top: 8, right: 8 }}><IconButton icon={X} soft label={labels.remove_image} onPress={() => update(key, current => ({ ...current, media: current.media?.filter(other => other.slot !== 'gallery' || other.asset_id !== item.asset_id) }))} ink={ink} /></View> : null}
            </View> })}
        </View>
        {caption(key, block)}
        {active ? photoSteps(key, false, pick) : null}
      </View>
    }
    return <View style={frame}><Text style={muted}>{canvas.block_labels[block.type] ?? block.type}</Text></View>
  }

  // "/" offers what the bar's + does, but for the line it is typed on.
  const slashInserts = [...inserts].filter(entry => entry.value !== 'paragraph').sort((one, other) => ARTICLE_INSERTS.indexOf(one.value) - ARTICLE_INSERTS.indexOf(other.value)).map(({ value: type, label }) => ({ value: type, label }))
  const section = (entry: ArticleBlock, index: number) => {
    const key = keyOf(entry), active = selected === key && !disabled
    const watch = web ? {
      // Choosing a block draws what can be done to it, which would move a button out from under the press on it.
      onMouseDown: (event: { target: unknown; preventDefault(): void }) => { if ((event.target as Element).closest('button, [role="button"]')) event.preventDefault() },
      onFocus: () => choose(key),
      ...isTextBlock(entry) ? {} : { tabIndex: disabled ? -1 as const : 0 as const, onKeyDown: (event: { target: unknown; currentTarget: unknown; preventDefault(): void; nativeEvent: KeyboardEvent }) => {
        // A field inside a block is not the block: an empty caption's backspace leaves the image.
        if (disabled || event.target !== event.currentTarget) return
        const { key: pressed, metaKey, ctrlKey, shiftKey, altKey } = event.nativeEvent
        if ((metaKey || ctrlKey) && shiftKey && (pressed === 'ArrowUp' || pressed === 'ArrowDown')) { event.preventDefault(); move(key, pressed === 'ArrowUp' ? -1 : 1) }
        else if (!metaKey && !ctrlKey && !altKey && (pressed === 'Backspace' || pressed === 'Delete')) { event.preventDefault(); remove(key, pressed === 'Backspace' ? 'back' : 'forward') }
      } },
      // A written block is chosen as its editor takes the keyboard: choosing it at the touch moves it out from under the tap.
    } : rich(entry) ? {} : { onTouchEnd: () => setSelected(key) }
    // An empty line, or one that is only "/" and what is looked for, is not a block yet: it has no edge.
    const edged = active && !(entry.type === 'markdown' && /^\/?\S*$/.test(blockText(entry)) && (isEmptyText(entry) || blockText(entry).startsWith('/')))
    return <View key={key} testID={`article-block-${index}`} ref={(node: React.ComponentRef<typeof View> | null) => { if (node) sections.current.set(key, node); else sections.current.delete(key) }} {...watch as object}
      style={{ gap: 8, zIndex: active ? 1 : 0, ...web && { outlineColor: 'transparent' } }}>
      {/* The tools have a row of their own over the block, so they cover no writing; it stays at the top of the page while a longer block passes under it. */}
      {edged && block ? <View style={{ display: at('lg', 'none', 'flex'), marginHorizontal: -8, paddingBottom: 6, zIndex: 2, backgroundColor: ink.background, ...web && { position: 'sticky' as 'absolute', top: 0 } }}>
        <BlockToolbar ink={ink} controls={block} floating /></View> : null}
      <View testID="article-block-body">
        {edged ? <View pointerEvents="none" style={{ position: 'absolute', inset: -8, borderWidth: 1.5, borderColor: ink.text, borderRadius: 8 }} /> : null}
        {content(entry)}
      </View>
      {refused?.key === key && refused.sent === JSON.stringify(entry) ? <Text testID="article-block-problem" style={{ color: ink.accent, fontSize: 14, lineHeight: 20 }}>{refused.message}</Text> : null}
    </View>
  }

  return <View testID="article-canvas" style={{ width: '100%', maxWidth: 680, alignSelf: 'center', gap: 16, paddingBottom: 40 }}>
    <TextField ink={ink} accessibilityLabel={canvas.title_label} placeholder={canvas.title_placeholder} aria-required value={title.value} editable={!disabled} multiline rows={1} submitBehavior="submit" frame="plain" problem={title.problem}
      onFocus={() => setSelected(undefined)} onSubmitEditing={() => focusOn(latest.current.find(isTextBlock))} onChangeText={next => { remember('title'); redraw(count => count + 1); title.change(next.replace(/[\r\n]+/g, ' ')) }}
      style={{ paddingHorizontal: 0, paddingVertical: 0, minHeight: at('lg', 34, 46), fontSize: at('lg', 27, 38), lineHeight: at('lg', 34, 46), fontWeight: '700', ...!title.problem && { borderBottomWidth: 0 } }} />
    {title.problem ? <Text nativeID={title.problem.id} style={{ color: ink.accent, fontSize: 14, lineHeight: 20 }}>{title.problem.message}</Text> : null}
    {blocks.map(section)}
    {problem ? <Text nativeID={problem.id} style={{ color: ink.accent, fontSize: 14, lineHeight: 20 }}>{problem.message}</Text> : null}
    <DocumentSheet busy={false} visible={adding} sheet={{ id: 'add-a-block', accessibility_label: labels.add_block, close_label: labels.close, compact_below: 768, max_width: 420, corner_radius: 20 }} ink={ink}
      dismiss={() => setAdding(false)} dismissed={() => { const type = chosen.current; chosen.current = undefined; if (type) insert(type) }}>
      {() => <View style={{ width: '100%', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 20, gap: 8 }}>
        {canvas.insert_groups.map(group => <View key={group.label} role="group" aria-label={group.label} style={{ gap: 4 }}>
          <Text style={{ color: ink.secondary, fontSize: 12, lineHeight: 16 }}>{group.label}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            {group.inserts.map(entry => <InsertTile key={entry.value} ink={ink} icon={entry.icon} label={entry.label} onPress={() => { setAdding(false); if (Platform.OS === 'android') insert(entry.value); else chosen.current = entry.value }} />)}
          </View>
        </View>)}
      </View>}
    </DocumentSheet>
  </View>
}
