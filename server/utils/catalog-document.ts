import { HTTPError, type H3Event } from 'nitro'
import { platformText } from '~/shared/platform-locales'
import { applicationLocale } from '~/server/utils/localization'
import type { AgreementScreen } from '~/shared/booking-agreement-screen'
import { isCheckedKind, type CheckedKind } from '~/shared/catalog-routes'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * The words every catalog document's media library and fields use, in the reader's language: what a field says under it when its value cannot be
 * saved. A screen that uses a kind for another unit (a weight or a rate kept as a fixed decimal) names its own words, which are kept.
 */
export function finishCatalogDocument<T extends CatalogScreenDocument | AgreementScreen>(event: H3Event, document: T): T {
  if (!('fields' in document)) return document
  const locale = applicationLocale(event)
  document.media_library = { label: platformText(locale, 'cms.browse_your_media_library'), empty: platformText(locale, 'cms.no_photos_yet_upload_your_first_photo'), failed: platformText(locale, 'cms.failed_to_load_media_library'), close: platformText(locale, 'cms.close') }
  document.required_label = platformText(locale, 'cms.this_field_is_required')
  const invalid = {
    money: platformText(locale, 'cms.enter_a_valid_amount'), url: platformText(locale, 'cms.enter_a_valid_link'), email: platformText(locale, 'cms.please_enter_a_valid_email_address'), number: platformText(locale, 'cms.enter_a_valid_number'),
    date: platformText(locale, 'cms.choose_a_valid_calendar_date'), time: platformText(locale, 'cms.enter_a_valid_time'), datetime: platformText(locale, 'cms.enter_a_valid_time'), records: platformText(locale, 'cms.complete_every_row'),
    navigation: platformText(locale, 'cms.give_every_menu_item_a_link'), palette: platformText(locale, 'cms.enter_every_colour_as_hex'),
  } satisfies Record<CheckedKind, string>
  for (const field of document.fields) {
    if (field.figure?.money) field.invalid_label ??= invalid.money
    else if (isCheckedKind(field.kind)) field.invalid_label ??= invalid[field.kind]
    if (field.text_editor && field.max_length) {
      field.invalid_label ??= platformText(locale, 'cms.text_is_too_long')
      field.text_editor.counter = platformText(locale, 'cms.value_1_value_2_available', { value_1: '{remaining}', value_2: '{limit}' })
      field.text_editor.over_limit = platformText(locale, 'cms.value_1_over_the_limit_of_value_2', { value_1: '{over}', value_2: '{limit}' })
    }
    if (field.max_length || field.max_items || field.accepted_value !== undefined) field.invalid_label ??= platformText(locale, 'cms.check_this_field_value')
    if (field.suffix) field.accessible_label ??= platformText(locale, 'cms.label_with_unit_value_1_value_2', { value_1: field.label, value_2: field.suffix })
  }
  // A field that could stop Save without saying why is a screen built wrong: the request fails naming it, rather than sending a Save left off in silence.
  const unexplained = document.fields.find(field => !field.disabled && (!field.optional && !document.required_label || isCheckedKind(field.kind) && !field.invalid_label))
  if (unexplained) throw new HTTPError({ statusCode: 500, message: `The ${unexplained.kind} field ${unexplained.key} cannot be saved and does not say why` })
  return document
}
