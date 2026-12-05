import { useLocalStorage } from '@vueuse/core'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { isRecord } from '~/utils/api-clients'
import { authClient } from '~/lib/auth-client'
import { isValidInstant, isValidTimezone } from '~/utils/timezone'
import type { listScheduledGuestMessages, scheduledGuestMessage } from '~/server/domain/guest-messaging'
export type ScheduledMessage = ReturnType<typeof scheduledGuestMessage>
export type ScheduledMessagePage = Awaited<ReturnType<typeof listScheduledGuestMessages>>

function isPagination(value: unknown): boolean {
  return isRecord(value) && Number.isInteger(value.limit) && Number(value.limit) > 0 && Number(value.limit) <= 100
    && Number.isSafeInteger(value.offset) && Number(value.offset) >= 0 && typeof value.has_more === 'boolean'
    && (value.has_more ? value.next_offset === Number(value.offset) + Number(value.limit) : value.next_offset === null)
}
/** An outbox row: an automatic message about a booking, or a member's own send-later reply in a conversation. */
export function isScheduledMessage(value: unknown): value is ScheduledMessage {
  const text = (field: unknown) => typeof field === 'string' && Boolean(field)
  if (!isRecord(value) || !['id', 'organization_id', 'body'].every(key => text(value[key]))) return false
  const automatic = value.author_user_id === null
    ? text(value.template_title) && text(value.product_id) && text(value.booking_id) && Number.isSafeInteger(value.template_version) && typeof value.timezone === 'string' && isValidTimezone(value.timezone)
    : text(value.author_user_id) && text(value.conversation_id) && value.template_title === null && value.product_id === null && value.booking_id === null && value.template_id === null && value.template_version === null && value.timezone === null
  return automatic
    && ['pending', 'sending', 'sent', 'failed', 'needs_review', 'cancelled', 'skipped'].includes(String(value.status))
    && (value.conversation_id === null || typeof value.conversation_id === 'string') && (value.template_id === null || typeof value.template_id === 'string')
    && (value.due_at === null || isValidInstant(value.due_at))
    && ['reason', 'error_code', 'error_field', 'message_id', 'started_at', 'sent_at'].every(key => value[key] === null || typeof value[key] === 'string')
    && isValidInstant(value.created_at) && isValidInstant(value.updated_at)
}
export function isScheduledMessagePage(value: unknown): value is ScheduledMessagePage {
  return isRecord(value) && isPagination(value.pagination) && Array.isArray(value.messages) && value.messages.every(isScheduledMessage)
}
export function isScheduledMessageResponse(value: unknown): value is { message: ScheduledMessage } { return isRecord(value) && isScheduledMessage(value.message) }
export function isSuggestedReplies(value: unknown): value is { generation_id: string; suggestions: string[] } { return isRecord(value) && typeof value.generation_id === 'string' && Boolean(value.generation_id) && Array.isArray(value.suggestions) && value.suggestions.length > 0 && value.suggestions.length <= 3 && value.suggestions.every(item => typeof item === 'string' && Boolean(item.trim())) }

/** Suggested replies are each person's choice for one workspace in this browser; on until turned off. */
export function useSuggestedReplies(organizationId: MaybeRefOrGetter<string | null>) {
  const session = authClient.useSession()
  const scope = computed(() => `${session.value.data?.user.id ?? 'signed-out'}.${toValue(organizationId)}`)
  return useLocalStorage(computed(() => `blawby.suggested-replies.${scope.value}`), true)
}
