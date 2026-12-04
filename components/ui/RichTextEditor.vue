<template>
  <UEditor
    v-if="mode === 'rich'"
    v-slot="{ editor }"
    :model-value="modelValue"
    content-type="markdown"
    :placeholder="placeholder ?? t('cms.start_writing_in_markdown')"
    :editable="editable"
    class="w-full"
    :starter-kit="{ heading: { levels: [2, 3] }, trailingNode: false }"
    :handlers="customHandlers"
    :ui="{ content: 'p-0', base: 'p-0 sm:px-0' }"
    @update:model-value="value => emit('update:modelValue', String(value ?? ''))"
  >
    <UEditorToolbar v-if="editable" :editor="editor" :items="toolbarItems" layout="bubble" />
    <UEditorSuggestionMenu v-if="editable" :editor="editor" :items="suggestionItems" />
  </UEditor>
  <div v-else class="w-full space-y-2">
    <div v-if="editable" class="flex flex-wrap items-center gap-1" role="toolbar" :aria-label="t('cms.authoring_markdown_source_formatting')">
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_bold')" @click="wrapSelection('**', '**', t('cms.authoring_bold_text'))"><strong>B</strong></UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_italic')" @click="wrapSelection('_', '_', t('cms.authoring_italic_text'))"><em>I</em></UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.link')" @click="wrapSelection('[', '](https://)', t('cms.authoring_link_text'))">{{ t('cms.link') }}</UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_heading_2')" @click="prefixLines('## ')">H2</UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_heading_3')" @click="prefixLines('### ')">H3</UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_block_quote')" @click="prefixLines('> ')">{{ t('cms.authoring_quote') }}</UButton>
      <UButton size="xs" color="neutral" variant="ghost" :aria-label="t('cms.authoring_bulleted_list')" @click="prefixLines('- ')">{{ t('cms.list') }}</UButton>
      <span class="mx-1 h-5 border-l border-default" aria-hidden="true" />
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-image" @click="splitAtCursorAndInsert('image')">{{ blockRegistry.image.label }}</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-circle-help" @click="splitAtCursorAndInsert('faq')">{{ blockRegistry.faq.label }}</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-list-ordered" @click="splitAtCursorAndInsert('how_to')">{{ blockRegistry.how_to.label }}</UButton>
      <UButton size="xs" color="neutral" variant="ghost" icon="i-lucide-mail-plus" @click="splitAtCursorAndInsert('subscribe')">{{ blockRegistry.subscribe.label }}</UButton>
    </div>
    <textarea
      ref="textarea"
      :value="modelValue"
      :placeholder="placeholder ?? t('cms.start_writing_in_markdown')"
      :readonly="!editable"
      :aria-label="t('cms.authoring_article_markdown')"
      class="field-sizing-content min-h-32 w-full resize-none overflow-hidden border-0 bg-transparent p-0 font-mono text-base leading-7 text-inherit outline-none"
      @input="emitSource"
    />
  </div>
</template>

<script setup lang="ts">
import { createLinkHandler } from '@nuxt/ui/utils/editor'
import { tenantPageBlockRegistry } from '~/utils/tenant-page-blocks'
import type { EditorCustomHandlers, EditorSuggestionMenuItem, EditorToolbarItem } from '@nuxt/ui'
import { replaceMarkdownRange, splitMarkdownAt } from '~/utils/markdown-source'

type Editor = Parameters<EditorCustomHandlers[string]['execute']>[0]

const props = withDefaults(defineProps<{
  modelValue?: string
  placeholder?: string
  editable?: boolean
  mode?: 'rich' | 'source'
}>(), {
  modelValue: '',
  editable: true,
  mode: 'rich',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'split-insert': [payload: { after: string; blockType: 'image' | 'faq' | 'how_to' | 'subscribe'; editorMode: 'rich' | 'source' }]
}>()
const { t, locale } = useI18n()
const blockRegistry = computed(() => tenantPageBlockRegistry(locale.value))
const textarea = useTemplateRef<HTMLTextAreaElement>('textarea')

function emitSource(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}

function selection() {
  const element = textarea.value
  if (!element) throw new Error('Markdown source editor is not mounted')
  return { element, start: element.selectionStart, end: element.selectionEnd }
}

function replaceSelection(replacement: string, selectionStart: number, selectionEnd: number) {
  const { element, start, end } = selection()
  emit('update:modelValue', replaceMarkdownRange(props.modelValue, start, end, replacement))
  void nextTick(() => {
    element.focus()
    element.setSelectionRange(selectionStart, selectionEnd)
  })
}

function wrapSelection(prefix: string, suffix: string, placeholder: string) {
  const { start, end } = selection()
  const selected = props.modelValue.slice(start, end) || placeholder
  replaceSelection(`${prefix}${selected}${suffix}`, start + prefix.length, start + prefix.length + selected.length)
}

function prefixLines(prefix: string) {
  const { element, start, end } = selection()
  const lineStart = props.modelValue.lastIndexOf('\n', start - 1) + 1
  const rangeEnd = end > lineStart && props.modelValue[end - 1] === '\n' ? end - 1 : end
  const selected = props.modelValue.slice(lineStart, rangeEnd)
  const replacement = selected.split('\n').map(line => `${prefix}${line}`).join('\n')
  emit('update:modelValue', replaceMarkdownRange(props.modelValue, lineStart, rangeEnd, replacement))
  void nextTick(() => {
    element.focus()
    element.setSelectionRange(lineStart + prefix.length, lineStart + replacement.length)
  })
}

function splitAtCursorAndInsert(blockType: 'image' | 'faq' | 'how_to' | 'subscribe') {
  const { start } = selection()
  const { before, after } = splitMarkdownAt(props.modelValue, start)
  emit('update:modelValue', before)
  emit('split-insert', { after, blockType, editorMode: 'source' })
}

function splitRichTextAtCursor(editor: Editor, blockType: 'image' | 'faq' | 'how_to' | 'subscribe') {
  const { state } = editor
  const beforeNode = state.doc.cut(0, state.selection.from)
  const afterNode = state.doc.cut(state.selection.from, state.doc.content.size)
  if (!editor.markdown) throw new Error('Markdown editor extension is not available')
  const before = editor.markdown.serialize(beforeNode.toJSON())
  const after = editor.markdown.serialize(afterNode.toJSON()).trim()
  editor.chain().setMeta('addToHistory', false).setContent(before, { contentType: 'markdown' }).run()
  emit('split-insert', { after, blockType, editorMode: 'rich' })
}

const toolbarItems = computed<EditorToolbarItem[][]>(() => [[
  { kind: 'mark', mark: 'bold', 'aria-label': t('cms.authoring_bold'), tooltip: { text: t('cms.authoring_bold') }, icon: 'i-lucide-bold' },
  { kind: 'mark', mark: 'italic', 'aria-label': t('cms.authoring_italic'), tooltip: { text: t('cms.authoring_italic') }, icon: 'i-lucide-italic' },
  { kind: 'link', 'aria-label': t('cms.link'), tooltip: { text: t('cms.link') }, icon: 'i-lucide-link' },
], [
  { kind: 'heading', level: 2, 'aria-label': t('cms.authoring_heading_2'), tooltip: { text: t('cms.authoring_heading_2') }, icon: 'i-lucide-heading-2' },
  { kind: 'heading', level: 3, 'aria-label': t('cms.authoring_heading_3'), tooltip: { text: t('cms.authoring_heading_3') }, icon: 'i-lucide-heading-3' },
  { kind: 'blockquote', 'aria-label': t('cms.authoring_block_quote'), tooltip: { text: t('cms.authoring_block_quote') }, icon: 'i-lucide-quote' },
]])

const linkHandler = createLinkHandler()
const customHandlers = {
  link: {
    ...linkHandler,
    execute: (editor: Editor, item?: { href?: string }) => {
      if (editor.getAttributes('link').href) return linkHandler.execute(editor, item)
      const href = item?.href || window.prompt(t('cms.authoring_enter_the_url'))
      return href ? linkHandler.execute(editor, { ...item, href }) : editor.chain()
    },
  },
  insertStructuralBlock: {
    canExecute: () => true,
    execute: (editor: Editor, item?: { blockType?: 'image' | 'faq' | 'how_to' | 'subscribe' }) => {
      splitRichTextAtCursor(editor, item?.blockType ?? 'image')
      return editor.chain().focus()
    },
    isActive: () => false,
  },
} satisfies EditorCustomHandlers

const suggestionItems = computed<EditorSuggestionMenuItem<typeof customHandlers>[]>(() => [
  { kind: 'heading', level: 2, label: t('cms.authoring_heading_2'), icon: 'i-lucide-heading-2' },
  { kind: 'heading', level: 3, label: t('cms.authoring_heading_3'), icon: 'i-lucide-heading-3' },
  { kind: 'blockquote', label: t('cms.authoring_quote'), icon: 'i-lucide-quote' },
  { kind: 'bulletList', label: t('cms.authoring_bulleted_list'), icon: 'i-lucide-list' },
  { kind: 'orderedList', label: t('cms.authoring_numbered_list'), icon: 'i-lucide-list-ordered' },
  { kind: 'horizontalRule', label: blockRegistry.value.divider.label, icon: 'i-lucide-minus' },
  { kind: 'insertStructuralBlock', blockType: 'image', label: blockRegistry.value.image.label, icon: 'i-lucide-image' },
  { kind: 'insertStructuralBlock', blockType: 'faq', label: blockRegistry.value.faq.label, icon: 'i-lucide-circle-help' },
  { kind: 'insertStructuralBlock', blockType: 'how_to', label: blockRegistry.value.how_to.label, icon: 'i-lucide-list-ordered' },
  { kind: 'insertStructuralBlock', blockType: 'subscribe', label: blockRegistry.value.subscribe.label, icon: 'i-lucide-mail-plus' },
])
</script>
