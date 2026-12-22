// The Q&A record the dashboard screens list and edit.

export interface QaRow {
  id: string
  question: string
  answer: string | null
  status: 'published' | 'hidden'
  sort_order: number
  page_path: string | null
  upvote_count: number | null
  /** Where the record came from. An 'import' row is Google's and is read-only. */
  source: string | null
}
