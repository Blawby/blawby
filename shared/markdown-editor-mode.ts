export const markdownContainsHtml = (markdown: string): boolean => /<\/?[a-z][^>]*>/i.test(markdown)
export const markdownContainsTable = (markdown: string): boolean => /^\s*\|.*\|\s*$/m.test(markdown) || /<table\b/i.test(markdown)

export function markdownRequiresSourceMode(markdown: string): boolean {
  return markdownContainsTable(markdown) || markdownContainsHtml(markdown)
}

export function editorModeFor(markdown: string): 'rich' | 'source' {
  return markdownRequiresSourceMode(markdown) ? 'source' : 'rich'
}

/**
 * Writes the text of the rich editor as Markdown the way it was typed. TipTap (@tiptap/markdown 3.31) writes every `&`, `<` and `>` as an entity and has no option or handler
 * for text, so "Fish & chips" would be stored as "Fish &amp; chips". Only what Markdown would read as an entity, a tag or an autolink, or a quote at the start of a line, is
 * escaped, with TipTap's own backslash escapes for inline syntax. Text inside code is written unchanged.
 */
export function markdownText(text: string, code: boolean): string {
  if (code) return text
  return text.replace(/&(?=#?[0-9A-Za-z]+;)/g, '&amp;').replace(/<(?=[A-Za-z/!?])/g, '&lt;').replace(/^>/, '&gt;').replace(/([\\`*_[\]~])/g, '\\$1')
}
