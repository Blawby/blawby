import { useLocalStorage } from '@vueuse/core'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { authClient } from '~/lib/auth-client'

/** Suggested replies are each person's choice for one workspace in this browser; on until turned off. */
export function useSuggestedReplies(organizationId: MaybeRefOrGetter<string | null>) {
  const session = authClient.useSession()
  const scope = computed(() => `${session.value.data?.user.id ?? 'signed-out'}.${toValue(organizationId)}`)
  return useLocalStorage(computed(() => `blawby.suggested-replies.${scope.value}`), true)
}
