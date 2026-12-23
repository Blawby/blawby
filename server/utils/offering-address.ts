import { HTTPError } from 'nitro'
import type { OfferingSetupAnswer, OfferingSetupField } from '~/shared/offering-setup'
import { getLocation, updateLocation } from '~/server/utils/location-management'
import { assertRoleAllows } from '~/server/utils/member-access'
import { invalidOfferingAnswer, offeringField, offeringSetupChanged, submittedValue, type OfferingSetupContext } from '~/server/utils/offering-setup'
import { addressParts } from '~/server/utils/address-fields'
import { getPhoneCountry } from '~/utils/phone'
import { postalAddressFromAnswers, type PostalAddress } from '~/utils/postal-address'

export function offeringHasStreetAddress(address: PostalAddress | null) {
  if (!address) return false
  const street = address.addressLines[0]?.trim()
  const area = [address.locality, address.administrativeArea].filter(Boolean).join(', ')
  return Boolean(street && street !== area && street !== address.sublocality && street !== address.postalCode)
}

export const OFFERING_ADDRESS_REQUIRED: readonly string[] = ['country', 'street_address', 'city']

/** An address step's answers, by the keys the released apps' own screens and the shared address fields both send. */
export function offeringAddressFields({ locale }: OfferingSetupContext, address: PostalAddress | null, defaults?: {
  country?: string | null
  city?: string | null
  region?: string | null
  postalCode?: string | null
}, unfinished?: Record<string, string>): OfferingSetupField[] {
  const street = offeringHasStreetAddress(address)
  return addressParts(locale, { country: address?.regionCode ?? defaults?.country, street_address: street ? address?.addressLines[0] : null, address_line_2: street ? address?.addressLines.slice(1).join(', ') : null,
    sublocality: address?.sublocality, city: address?.locality ?? defaults?.city, region: address?.administrativeArea ?? defaults?.region, postal_code: address?.postalCode ?? defaults?.postalCode, ...unfinished })
    .map(({ key, label, value, choices }) => offeringField(key, label, key === 'country' ? 'country' : 'text', value,
      { ...(choices ? { choices } : {}), ...(OFFERING_ADDRESS_REQUIRED.includes(key) ? {} : { optional: true }) }))
}

/** The fields an unfinished address is kept by: the step's own, and the neighbourhood where the country chosen in the form has one. */
export function answeredAddressFields(fields: readonly OfferingSetupField[], answer: OfferingSetupAnswer): readonly OfferingSetupField[] {
  return !submittedValue(answer, 'sublocality') || fields.some(field => field.key === 'sublocality') ? fields : [...fields, offeringField('sublocality', '', 'text', '', { optional: true })]
}

export async function saveOfferingAddress(context: OfferingSetupContext, locationId: string, answer: OfferingSetupAnswer) {
  const { env, organizationId, actorId, principal, t } = context
  const db = env.DB
  await assertRoleAllows({ ...principal, permissions: { locations: ['update'] } })
  const current = await getLocation(db, organizationId, locationId)
  if (!current || current.status !== 'active') throw offeringSetupChanged(t)
  const streetAddress = submittedValue(answer, 'street_address')
  const city = submittedValue(answer, 'city')
  const country = submittedValue(answer, 'country')
  if (!getPhoneCountry(country)) throw invalidOfferingAnswer(t('offering_setup_choose_address_country'))
  if (!streetAddress || !city) throw invalidOfferingAnswer(t('offering_setup_enter_street_and_city'))
  const existing = current.address
  const sameStreet = existing?.regionCode === country && existing.locality === city && existing.addressLines[0] === streetAddress
  const address = postalAddressFromAnswers({
    country, streetAddress, city, addressLine2: submittedValue(answer, 'address_line_2'),
    region: submittedValue(answer, 'region'), postalCode: submittedValue(answer, 'postal_code'),
    // An answer from a screen that does not ask for the neighbourhood keeps the one saved with the same street.
    sublocality: 'sublocality' in answer.values ? submittedValue(answer, 'sublocality') : sameStreet ? existing.sublocality : undefined,
  })
  if (!address) throw invalidOfferingAnswer(t('offering_setup_enter_street_and_city'))
  if (current.address?.languageCode) address.languageCode = current.address.languageCode
  const result = await updateLocation(db, organizationId, locationId, {
    address,
    updated_at: answer.revision ?? (typeof current.updated_at === 'string' ? current.updated_at : undefined),
  }, actorId, env)
  if (result.status !== 200) throw new HTTPError({
    statusCode: result.status,
    statusMessage: 'error' in result.data ? String(result.data.error) : t('offering_setup_could_not_save_address'),
  })
}
