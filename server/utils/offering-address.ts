import { HTTPError } from 'nitro'
import type { OfferingSetupAnswer, OfferingSetupField } from '~/shared/offering-setup'
import { getLocation, updateLocation } from '~/server/utils/location-management'
import { assertRoleAllows } from '~/server/utils/member-access'
import { invalidOfferingAnswer, offeringField, offeringSetupChanged, submittedValue, type OfferingSetupContext } from '~/server/utils/offering-setup'
import { getPhoneCountry, listPhoneCountries } from '~/utils/phone'
import { postalAddressFromAnswers, type PostalAddress } from '~/utils/postal-address'

export function offeringHasStreetAddress(address: PostalAddress | null) {
  if (!address) return false
  const street = address.addressLines[0]?.trim()
  const area = [address.locality, address.administrativeArea].filter(Boolean).join(', ')
  return Boolean(street && street !== area && street !== address.sublocality && street !== address.postalCode)
}

export function offeringAddressFields({ locale, t }: OfferingSetupContext, address: PostalAddress | null, defaults?: {
  country?: string | null
  city?: string | null
  region?: string | null
  postalCode?: string | null
}): OfferingSetupField[] {
  const countries = new Intl.DisplayNames(locale, { type: 'region' })
  const street = offeringHasStreetAddress(address)
  return [
    offeringField('country', t('country'), 'country', address?.regionCode ?? defaults?.country ?? '', {
      choices: listPhoneCountries().map(({ code, name, emoji }) => ({ value: code, label: countries.of(code) ?? name, flag: emoji })),
    }),
    offeringField('street_address', t('street_address'), 'text', street ? address?.addressLines[0] : ''),
    offeringField('address_line_2', t('offering_setup_unit_floor_building'), 'text', street ? address?.addressLines.slice(1).join(', ') : '', { optional: true }),
    offeringField('city', t('city_or_town'), 'text', address?.locality ?? defaults?.city ?? ''),
    offeringField('region', t('province_or_region'), 'text', address?.administrativeArea ?? defaults?.region ?? '', { optional: true }),
    offeringField('postal_code', t('postal_code'), 'text', address?.postalCode ?? defaults?.postalCode ?? '', { optional: true }),
  ]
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
    sublocality: sameStreet ? existing.sublocality : undefined,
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
