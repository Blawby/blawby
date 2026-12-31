import { platformText } from '~/shared/platform-locales'

export const publicationChannels = { organization: 'website', facebook: 'facebook', instagram: 'instagram', discord: 'discord' } as const

export const publicationInstructions = {
  account_unlinked: 'post_reconnect_channel',
  connection_changed: 'post_reconnect_channel',
  connection_error: 'post_reconnect_channel',
  connection_incomplete: 'post_reconnect_channel',
  not_connected: 'post_reconnect_channel',
  caption_too_long: 'post_shorten_caption',
  container_expired: 'try_again',
  details_unavailable: 'refresh_status',
  empty_post: 'post_add_content',
  growth_plan_required: 'upgrade_to_value_1',
  media_not_public: 'post_media_not_public',
  media_required: 'post_add_media',
  media_too_large: 'post_smaller_media',
  not_published: 'try_again',
  provider_preparation_failed: 'try_again',
  provider_processing: 'post_try_later',
  provider_processing_failed: 'post_replace_media',
  provider_rejected: 'post_check_content',
  provider_unreachable: 'refresh_status',
  rate_limited: 'post_try_later',
  removed: 'new_post',
  stale_revision: 'post_refresh',
  target_conflict: 'new_post',
  too_many_hashtags: 'post_remove_hashtags',
  too_many_media: 'post_remove_media',
  too_many_mentions: 'post_remove_mentions',
  unsupported_combination: 'post_replace_media',
  unsupported_media_type: 'post_replace_media',
  video_duration: 'post_replace_media',
  website_publication_incomplete: 'post_refresh',
} as const

export type PublicationCode = keyof typeof publicationInstructions

export function publicationInstruction(locale: string, code: PublicationCode, channel: string) {
  return platformText(locale, `cms.${publicationInstructions[code]}`, { value_1: code === 'growth_plan_required' ? 'Growth' : channel })
}
