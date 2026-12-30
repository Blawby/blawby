import assert from 'node:assert/strict'
import test from 'node:test'
import { autocompletePlaces, findPlaceAt, getPlaceDetails } from '../../server/utils/google-places.ts'

const SESSION = '3f1c2a4e-8b7d-4c1e-9a2b-5d6e7f8a9b0c'

async function capture<T>(body: unknown, run: () => Promise<T>) {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    return { result: await run(), calls }
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('autocomplete keeps well-formed predictions and drops malformed ones', async () => {
  const { result } = await capture({
    suggestions: [
      { placePrediction: { placeId: 'ChIJ-a', types: ['restaurant', 'establishment'], text: { text: 'Kikuzuki, Ao Nang, Thailand' }, structuredFormat: { mainText: { text: 'Kikuzuki' }, secondaryText: { text: 'Ao Nang, Thailand' } } } },
      { placePrediction: { placeId: 'ChIJ-b', text: { text: 'Thailand' }, structuredFormat: { mainText: { text: 'Thailand' } } } },
      { placePrediction: { text: { text: 'No id' }, structuredFormat: { mainText: { text: 'No id' } } } },
      { placePrediction: { placeId: 'ChIJ-c', text: { text: 'No main text' }, structuredFormat: {} } },
      { placePrediction: { placeId: 'ChIJ-d', structuredFormat: { mainText: { text: 'No full text' } } } },
      { queryPrediction: { text: { text: 'kikuzuki near me' } } },
    ],
  }, () => autocompletePlaces('key-1', 'Kikuzuki', SESSION))
  assert.deepEqual(result, [
    { google_place_id: 'ChIJ-a', name: 'Kikuzuki', address_label: 'Ao Nang, Thailand', full_text: 'Kikuzuki, Ao Nang, Thailand', business: true },
    { google_place_id: 'ChIJ-b', name: 'Thailand', address_label: '', full_text: 'Thailand', business: false },
  ])
  const empty = await capture({}, () => autocompletePlaces('key-1', 'zzzzzz', SESSION))
  assert.deepEqual(empty.result, [])
})

test('Place Details answers the phone in E.164, from the number that names its country', async () => {
  const listed = await capture({ id: 'ChIJ-a', internationalPhoneNumber: '+66 95 293 2112' }, () => getPlaceDetails('key-1', 'ChIJ-a'))
  assert.equal(listed.result.phone, '+66952932112')
  const unlisted = await capture({ id: 'ChIJ-a' }, () => getPlaceDetails('key-1', 'ChIJ-a'))
  assert.equal(unlisted.result.phone, null)
})

test('a street-only Google result keeps its area components separate from a postal address', async () => {
  const road = {
    id: 'road',
    addressComponents: [
      { types: ['route'], longText: 'Example Road' },
      { types: ['sublocality_level_1', 'political'], longText: 'Ao Nang' },
      { types: ['locality', 'political'], longText: 'Krabi' },
      { types: ['administrative_area_level_1', 'political'], longText: 'Krabi Province' },
      { types: ['postal_code'], longText: '81000' },
      { types: ['country', 'political'], longText: 'Thailand', shortText: 'TH' },
    ],
    timeZone: { id: 'Asia/Bangkok' },
  }
  for (const purpose of ['address', undefined] as const) {
    const { result, calls } = await capture(road, () => getPlaceDetails('key-1', 'road', { purpose }))
    assert.ok(new Headers(calls[0].init?.headers).get('X-Goog-FieldMask')?.split(',').includes('addressComponents'))
    assert.equal(result.address, null)
    assert.deepEqual(result.addressArea, { regionCode: 'TH', languageCode: undefined, locality: 'Krabi', sublocality: 'Ao Nang', administrativeArea: 'Krabi Province', postalCode: '81000' })
    assert.equal(result.timezone, 'Asia/Bangkok')
  }

  const { result } = await capture({
    postalAddress: { addressLines: [], administrativeArea: 'England' },
    addressComponents: [{ types: ['postal_town'], longText: 'Oxford' }],
  }, () => getPlaceDetails('key-1', 'road', { purpose: 'address' }))
  assert.equal(result.address, null)
  assert.deepEqual(result.addressArea, { regionCode: undefined, languageCode: undefined, locality: 'Oxford', sublocality: undefined, administrativeArea: 'England', postalCode: undefined })

  const postalAddress = { addressLines: ['10 Example Road'], regionCode: 'TH', locality: 'Krabi' }
  const numbered = await capture({ ...road, postalAddress }, () => getPlaceDetails('key-1', 'house', { purpose: 'address' }))
  assert.deepEqual(numbered.result.address, postalAddress)
  assert.equal(numbered.result.addressArea, null)
})

test('a position resolves to its nearest street address, or to its road where there is none', async () => {
  const point = { latitude: 8.0325, longitude: 98.8225 }
  const area = [{ placeId: 'plus', types: ['plus_code'] }, { placeId: 'road', types: ['route'] }]
  const street = await capture({ results: [...area, { placeId: 'house', types: ['premise'], postalAddress: { addressLines: ['8'] } }] }, () => findPlaceAt('key-1', point))
  assert.equal(street.result, 'house')
  assert.equal((await capture({ results: area }, () => findPlaceAt('key-1', point))).result, 'road')
  await assert.rejects(capture({}, () => findPlaceAt('key-1', point)), /no place/)
})
