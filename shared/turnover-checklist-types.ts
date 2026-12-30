/** The shapes of a turnover checklist, shared by the server and the dashboard app; the functions that read and word them are in `turnover-checklist.ts`. */
export const CHECKLIST_ITEM_TYPES = ['confirm', 'count'] as const
export type ChecklistItemType = typeof CHECKLIST_ITEM_TYPES[number]

export const CHECKLIST_LIMITS = { items: 30, title: 100, instructions: 500, count: 999 } as const

/** One item as the home stores it. */
export interface TurnoverChecklistItem {
  /** Stable: an answer and the item's reference photo name it. */
  id: string
  title: string
  instructions: string | null
  type: ChecklistItemType
  /** For `count`: the number required, or the number per arriving guest when `per_guest`. Null for `confirm`. */
  minimum: number | null
  per_guest: boolean
  /** For a `per_guest` count: what is required when no same-day arrival is booked. */
  baseline: number | null
  photo_required: boolean
}

export interface ChecklistPhoto { id: string; url: string; thumbnail_url: string }

/** A home's checklist as the editor and MCP read it. */
export interface HomeTurnoverChecklist {
  product_id: string
  items: Array<TurnoverChecklistItem & { reference_photo: ChecklistPhoto | null }>
  /** What a save sends back as `expected_revision`, so it never overwrites a change it did not read. */
  revision: string
}

/** An item written by the editor or MCP: no id for a new one; the reference photo by asset id, or null for none. */
export type ChecklistItemInput = Omit<TurnoverChecklistItem, 'id'> & { id?: string; reference_photo_id: string | null }

/** The arrival a job's counts follow: the next confirmed stay at the home after this turnover. */
export interface ChecklistArrival { guests: number; check_in_date: string }

/** A turnover job's checklist, resolved when the job is read. */
export interface TaskChecklist {
  arrival: ChecklistArrival | null
  /** "4 guests arriving Fri, Nov 28" or "No same-day arrival". */
  arrival_label: string
  /** The viewer is an owner or admin and may close the job without the checklist; anyone else is refused `CHECKLIST_REQUIRED`. */
  close_without: boolean
  items: TaskChecklistItem[]
}

/** One item a job requires: a confirm, or a count with the number this job requires. */
export type TaskChecklistItem = Pick<TurnoverChecklistItem, 'id' | 'title' | 'instructions' | 'photo_required'> & { reference_photo: ChecklistPhoto | null }
  & ({ type: 'confirm'; required: null } | { type: 'count'; required: number })

/** A cleaner's answer to one item: `confirmed` for a confirm, `counted` for a count. Its photo travels as the multipart file `photo:<id>`. */
export interface ChecklistAnswer { id: string; confirmed?: boolean; counted?: number }

/** One item of a submission, as it was required and as it was answered. */
export type SubmittedChecklistItem = SubmittedChecklistItemBase & (
  | { type: 'confirm'; required: null; counted: null; confirmed: boolean; shortage: null }
  /** `shortage`: how many short of required. */
  | { type: 'count'; required: number; counted: number; confirmed: null; shortage: number })

interface SubmittedChecklistItemBase extends Pick<TurnoverChecklistItem, 'id' | 'title' | 'instructions' | 'photo_required'> {
  /** Short on a count, or a confirm answered no. */
  flagged: boolean
  /** The cleaner's photo: one of the message's own photos. */
  photo_id: string | null
  /** The reference photo the item had when it was submitted, by asset id: its link is made when the submission is read, as it expires. */
  reference_photo: Pick<ChecklistPhoto, 'id'> | null
}

/** What the closing message's payload holds (`payload.checklist`): the checklist as it was made against. */
export interface ChecklistSubmission {
  task_id: string
  arrival: ChecklistArrival | null
  arrival_label: string
  items: SubmittedChecklistItem[]
  /** The cleaner's own words with it. */
  note: string | null
}

/** A submission as a conversation draws it: flagged items first, each with the cleaner's photo. */
export interface ChecklistSubmissionView extends Omit<ChecklistSubmission, 'items'> {
  /** "3 of 4 done · 1 short". */
  summary: string
  items: Array<SubmittedChecklistItem & { photo: ChecklistPhoto | null; reference_photo: ChecklistPhoto | null }>
}
