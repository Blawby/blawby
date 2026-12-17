import { firstMenuResumeStep } from '~/server/utils/first-menu-progress'
import { HTTPError } from 'nitro'
import { execute } from '~/server/db'
import type { OfferingSetupAnswer, OfferingSetupResponse } from '~/shared/offering-setup'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { majorAmountToMinor, minorAmountToMajor } from '~/shared/prices'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { firstMenuSectionSetupPath } from '~/server/utils/dashboard-links'
import { setSingleMediaPlacement } from '~/server/utils/media-placement'
import { firstMenuSetupApplies, parseOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { createCollection, createProduct, listCollectionProducts, resolveVariantPrice, setCollectionProducts, updateCollection, updateProduct } from '~/server/utils/product-management'
import { requireTrimmedProductString } from '~/server/utils/product-validation'
import { currencySymbol, invalidOfferingAnswer, offeringDestination, offeringField, offeringScreen, offeringSetupChanged, offeringToday, submittedValue, type OfferingSetupContext } from '~/server/utils/offering-setup'

const menuKey = (locationId: string) => `first-menu-setup:${locationId}`
const stages = ['section', 'dish', 'photo', 'description', 'price'] as const
type Step = typeof stages[number]

function menuSetupPayload(context: OfferingSetupContext) {
  const payload = context.read.draft ? parseOnboardingDraftPayload(context.read.draft.payload_json) : null
  return payload && firstMenuSetupApplies(payload) ? payload : null
}

function readMenuSetup(context: OfferingSetupContext, locationId: string) {
  const { t } = context
  const { draft, collections: sections, currency, photos } = context.read
  const products = context.read.products.filter(product => product.locations.some(row => row.location_id === locationId))
  const payload = menuSetupPayload(context)
  if (!draft || !payload) return null
  const creation = context.read.creation(menuKey(locationId))
  const menuSections = sections.filter(section => section.location_id === locationId || section.location_id === null)
  const draftDishes = products.filter(product => product.variants.length === 1 && !product.publications.some(row => row.published)
    && product.locations.some(row => row.location_id === locationId && row.active && !row.published))
  const dish = creation.productId ? draftDishes.find(product => product.id === creation.productId) : undefined
  if (products.length && !dish) return null
  const selectedSectionId = payload.first_menu_section_ids?.[locationId]
  const eligibleSections = dish ? menuSections.filter(section => dish.collections.some(row => row.collection_id === section.id)) : menuSections
  const section = selectedSectionId ? eligibleSections.find(section => section.id === selectedSectionId)
    : eligibleSections.length === 1 ? eligibleSections[0] : undefined
  if (selectedSectionId && !section || dish && !section) throw offeringSetupChanged(t, 'collection_id')
  const variant = dish?.variants[0]
  const price = variant ? resolveVariantPrice(variant, { currency, location_id: locationId, billing: { type: 'one_time' } }) : null
  const photo = dish ? photos.get(dish.id)?.[0] : undefined
  const resume = firstMenuResumeStep({ section: Boolean(section), dish: Boolean(dish), photo: Boolean(photo),
    description: Boolean(dish?.description.trim()), price: Boolean(price), skips: dish ? payload.first_menu_skips?.[dish.id] : undefined })
  return { draft, menuSections, section, creationKey: creation.key, chosenSectionId: selectedSectionId, dish, variant, currency, price, photo, resume }
}

export async function firstMenuSetup(context: OfferingSetupContext, locationId: string | undefined, requested: string | undefined, answer: OfferingSetupAnswer | null): Promise<OfferingSetupResponse> {
  const { db, env, organizationId, orgSlug, actorId, principal, t } = context
  if (!locationId) {
    if (answer?.action === 'exit') return { to: context.exitTo ?? offeringToday(orgSlug) }
    const locations = [...context.read.fullLocations.values()].filter(location => location.status === 'active')
    if (!locations.length) return { to: `${offeringToday(orgSlug)}/locations/new` }
    if (!menuSetupPayload(context)) return { to: `${offeringToday(orgSlug)}/products?kind=menu` }
    const available = locations.flatMap(location => {
      const state = readMenuSetup(context, location.id)
      return state && (!state.dish || state.resume) ? [{ location, state }] : []
    })
    const unfinished = available.filter(({ state }) => state.dish && state.resume)
    if (unfinished.length === 1) {
      const saved = unfinished[0]!
      return { to: `${firstMenuSectionSetupPath(orgSlug, saved.location.id)}&step=${saved.state.resume}`, guide: true }
    }
    if (!available.length) return { to: `${offeringToday(orgSlug)}/products?kind=menu` }
    if (answer) {
      if (answer.step !== 'location') throw offeringSetupChanged(t)
      const selected = submittedValue(answer, 'location')
      if (!available.some(({ location }) => location.id === selected)) throw invalidOfferingAnswer(t('offering_setup_choose_menu_location'))
      return { to: firstMenuSectionSetupPath(orgSlug, selected), guide: true }
    }
    return offeringScreen(t, { id: 'location', title: t('offering_setup_choose_menu_location'), index: 0, total: 1,
      fields: [offeringField('location', t('location'), 'choice', '', { choices: available.map(({ location }) => ({ value: location.id, label: location.title })) })],
      backTo: context.exitTo ?? offeringToday(orgSlug), exitTo: context.exitTo ?? offeringToday(orgSlug) })
  }
  const location = context.read.fullLocations.get(locationId)
  if (location?.id !== locationId || location.status !== 'active') {
    throw new HTTPError({ statusCode: 404, statusMessage: t('offering_setup_active_location_not_found'), data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
  }
  const today = offeringToday(orgSlug)
  const exitTo = context.exitTo ?? today
  const state = readMenuSetup(context, locationId)
  if (!state) return { to: answer?.action === 'exit' ? exitTo : `${today}/products?kind=menu` }
  const { draft, menuSections, section, chosenSectionId, creationKey, dish, variant, currency, price, photo, resume } = state
  if (!resume && dish) return answer?.action === 'exit' ? { to: exitTo } : offeringDestination(orgSlug, 'menu', dish.id, locationId)
  const canNameSection = menuSections.length === 0
    || (menuSections.length === 1 && section?.location_id === locationId && chosenSectionId === section.id)
  const steps = stages.filter(step => step !== 'section' || menuSections.length > 1 || canNameSection)
  const resumeIndex = steps.indexOf(resume!)
  const requestedIndex = steps.findIndex(step => step === requested)
  const index = requestedIndex >= 0 && requestedIndex <= resumeIndex ? requestedIndex : resumeIndex
  const step = steps[index]!
  const guide = firstMenuSectionSetupPath(orgSlug, locationId)
  const stepPath = (next: Step) => `${guide}&step=${next}`
  const revision = JSON.stringify([chosenSectionId, section?.id, section?.updated_at, dish?.id, dish?.updated_at, photo?.asset_id, menuSections.map(row => row.id)])
  const actor = { actorId }
  const questions = {
    section: menuSections.length > 1 ? { title: t('offering_setup_dish_section_prompt'), fields: [
      offeringField('section', t('offering_setup_menu_section'), 'choice', section?.id, { choices: menuSections.map(row => ({ value: row.id, label: row.name })) }),
    ] } : { title: t('offering_setup_first_section_prompt'), fields: [
      offeringField('section', t('offering_setup_section_name'), 'text', section?.name, { placeholder: t('offering_setup_small_plates_example'), max_length: PRODUCT_LIMITS.collectionName }),
    ] },
    dish: { title: t('offering_setup_first_dish_prompt'), fields: [
      offeringField('dish', t('offering_setup_dish_name'), 'text', dish?.name, { placeholder: t('offering_setup_dish_name_example'), max_length: PRODUCT_LIMITS.name }),
    ] },
    photo: { title: t('offering_setup_dish_photo_prompt'), fields: [
      offeringField('photo', t('offering_setup_dish_photo'), 'photo', photo?.asset_id, { optional: true, display_url: mediaStillUrl(photo) ?? undefined }),
    ] },
    description: { title: t('offering_setup_dish_description_prompt'), fields: [
      offeringField('description', t('description'), 'textarea', dish?.description, { optional: true, max_length: PRODUCT_LIMITS.description }),
    ] },
    price: { title: t('offering_setup_dish_price_prompt'), fields: [
      offeringField('price', t('price'), 'money', price ? minorAmountToMajor(price.unit_amount, currency) : '', { optional: true, symbol: currencySymbol(currency), min: 0 }),
    ] },
  }
  if (!answer) return offeringScreen(t, { id: step, ...questions[step], index, total: steps.length, backTo: index > 0 ? stepPath(steps[index - 1]!) : exitTo, exitTo, revision })
  if (answer.step !== step || answer.revision !== revision) throw offeringSetupChanged(t)
  const value = submittedValue(answer, step)
  const exit = answer.action === 'exit'
  if (exit && !value && (!questions[step].fields[0]?.optional || !questions[step].fields[0]?.value)) return { to: exitTo }
  if (step === 'section') {
    let selected = section
    if (menuSections.length > 1) {
      selected = menuSections.find(candidate => candidate.id === value)
      if (!selected) throw invalidOfferingAnswer(t('offering_setup_choose_menu_section'))
      if (dish && section && selected.id !== section.id) {
        const [source, destination] = await Promise.all([section, selected].map(row =>
          listCollectionProducts(db, { organizationId, collectionId: row.id }).then(products => products.map(product => product.id)),
        ))
        if (!source || !destination || !source.includes(dish.id)) throw offeringSetupChanged(t)
        await setCollectionProducts(db, {
          organizationId, collectionId: section.id, actor, expectedProductIds: source,
          productIds: source.filter(id => id !== dish.id),
          moveTo: { collection_id: selected.id, expected_product_ids: destination },
        })
      }
    } else {
      const name = requireTrimmedProductString(value, 'section name', PRODUCT_LIMITS.collectionName)
      if (!selected) selected = await createCollection(db, { organizationId, collection: { name, location_id: locationId }, actor, firstAtLocation: true })
      else if (selected.location_id !== locationId) throw offeringSetupChanged(t)
      else if (name !== selected.name) await updateCollection(db, { organizationId, collectionId: selected.id, patch: { name }, actor, expectedUpdatedAt: selected.updated_at })
    }
    if (!dish && selected.id !== chosenSectionId) {
      const result = await execute(db, `UPDATE onboarding_drafts
        SET payload_json = json_set(payload_json, '$.first_menu_section_ids', json_patch(
          COALESCE(json_extract(payload_json, '$.first_menu_section_ids'), json('{}')), json_object(?, ?)))
        WHERE id = ? AND organization_id = ? AND status = 'committed'
          AND (SELECT value FROM json_each(payload_json, '$.first_menu_section_ids') WHERE key = ?) IS ?`,
      [locationId, selected.id, draft.id, organizationId, locationId, chosenSectionId ?? null])
      if (result.meta.changes !== 1) throw offeringSetupChanged(t)
    }
  } else if (step === 'dish') {
    const name = requireTrimmedProductString(value, 'dish name', PRODUCT_LIMITS.name)
    if (!dish) {
      if (!section) throw offeringSetupChanged(t)
      const existing = await listCollectionProducts(db, { organizationId, collectionId: section.id })
      await createProduct(db, {
        organizationId, env, actor, product: { kind: 'dish', name }, publication: { published: false },
        placement: { collection_id: section.id, location_id: locationId, expected_product_ids: existing.map(row => row.id), first_menu: true }, idempotencyKey: creationKey,
      })
    } else if (name !== dish.name) {
      await updateProduct(db, { organizationId, env, actor, productId: dish.id, patch: { name, updated_at: dish.updated_at } })
    }
  } else {
    if (!dish || !variant) throw offeringSetupChanged(t)
    const target = { organizationId, env, actor, productId: dish.id }
    if (step === 'price') {
      let unitAmount: number | undefined
      if (value) {
        try { unitAmount = majorAmountToMinor(value, currency) }
        catch (cause) { throw new HTTPError({ statusCode: 400, statusMessage: t('enter_a_valid_price'), cause }) }
      }
      const scoped = price?.location_id === locationId ? price : null
      const prices = unitAmount === undefined ? scoped ? [{ id: scoped.id, active: false }] : []
        : scoped?.unit_amount === unitAmount ? [] : [scoped ? { id: scoped.id, unit_amount: unitAmount } : { location_id: locationId, currency, unit_amount: unitAmount }]
      if (prices.length) await updateProduct(db, { ...target, patch: { updated_at: dish.updated_at, variants: [{ id: variant.id, prices }] } })
    }
    if (step === 'photo' && value !== (photo?.asset_id ?? '')) {
      await setSingleMediaPlacement(db, { organizationId, env, principal, placement: { owner_type: 'product', owner_id: dish.id, slot: 'image' }, assetId: value || null, imageOnly: true })
    }
    if (step === 'description' && value !== dish.description) {
      if (value.length > PRODUCT_LIMITS.description) throw invalidOfferingAnswer(t('offering_setup_description_too_long'))
      await updateProduct(db, { ...target, patch: { description: value, updated_at: dish.updated_at } })
    }
    if (!value) {
      const result = await execute(db, `UPDATE onboarding_drafts
        SET payload_json = json_set(payload_json, '$.first_menu_skips', json_patch(
          COALESCE(json_extract(payload_json, '$.first_menu_skips'), json('{}')),
          json_object(?, json_object(?, json('true')))))
        WHERE id = ? AND organization_id = ? AND status = 'committed'`, [dish.id, step, draft.id, organizationId])
      if (result.meta.changes !== 1) throw offeringSetupChanged(t)
    }
  }
  if (exit) return { to: exitTo }
  if (step === 'price' && dish) return offeringDestination(orgSlug, 'menu', dish.id, locationId)
  return { to: stepPath(steps[index + 1]!), guide: true }
}
