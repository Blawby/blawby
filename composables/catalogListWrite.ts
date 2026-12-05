import type { CatalogListEdit } from '~/shared/catalog-screen'

export async function writeCatalogListEdit(
  action: CatalogListEdit,
  ids: string[],
  expected: string[],
  target?: NonNullable<CatalogListEdit['targets']>[number],
) {
  const moving = action.mode === 'move' ? target : undefined
  const addingToTarget = action.mode === 'add' && action.targets !== undefined
  const path = addingToTarget ? target?.path : action.path
  const collectionId = addingToTarget ? target?.id : action.collection_id
  if (!path || action.resource === 'items' && !collectionId || action.mode === 'move' && !moving) {
    throw new Error('Choose a destination from the current list.')
  }
  const result = await applicationFetch(path, {
    method: 'PUT',
    body: action.resource === 'sections'
      ? { collection_ids: ids, expected_collection_ids: expected, location_id: action.location_id ?? null }
      : { product_ids: ids, expected_product_ids: expected, ...(moving ? { move_to: { collection_id: moving.id, expected_product_ids: moving.expected_ids } } : {}) },
    validate: (value): value is Record<string, unknown> => isRecord(value) && value.success === true,
  })
  const rows = Array.isArray(result.memberships) ? result.memberships : []
  const ordered = action.resource === 'sections'
    ? Array.isArray(result.collections) && result.collections.map(entry => isRecord(entry) && entry.id)
    : rows.find(entry => isRecord(entry) && entry.collection_id === collectionId)?.product_ids
  if (!Array.isArray(ordered) || JSON.stringify(ordered) !== JSON.stringify(ids)) throw new Error('The saved order could not be verified.')
  if (moving) {
    const actual = rows.find(entry => isRecord(entry) && entry.collection_id === moving.id)?.product_ids
    const moved = expected.filter(id => !ids.includes(id))
    if (!Array.isArray(actual) || JSON.stringify(actual) !== JSON.stringify([...new Set([...moving.expected_ids, ...moved])])) {
      throw new Error('The destination’s saved order could not be verified.')
    }
  }
}
