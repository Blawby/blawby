import type { PageNode } from './booking-routes'
import { nodeAt } from './booking-routes'

/**
 * One screen of the product editor: where it nests, the name its panel carries, and the document it reads.
 * `screen` names the document when it is not the path; `:name` is a route param and `?name` a query value appended when present.
 * `field` marks a field of the product (read at the catalog's location scope) rather than a screen of the stay listing.
 */
export interface ProductScreen { path: string; id: string; screen?: string; field?: true; index?: true | 'when-open'; column?: 'leaf' }

const PRODUCT_PATH = '/dashboard/:org_slug()/products/:product_id()'
const NAME = 'dashboard-org_slug-products-product_id'

export const PRODUCT_SCREENS: readonly ProductScreen[] = [
  { path: 'accessibility', id: 'product-accessibility', index: true },
  { path: 'accessibility/:feature', id: 'product-accessibility-feature' },
  { path: 'agreement', id: 'product-agreement', index: true },
  { path: 'agreement/pdf', id: 'product-agreement-pdf' },
  { path: 'agreement/template', id: 'product-agreement-template' },
  { path: 'amenities', id: 'product-amenities' },
  { path: 'amenities/unavailable', id: 'product-amenities-unavailable' },
  { path: 'amenities/:code', id: 'product-amenity' },
  { path: 'arrival-time', id: 'product-arrival-time' },
  { path: 'attributes/:definition_id', id: 'product-attribute', field: true },
  { path: 'availability', id: 'product-stay-availability' },
  { path: 'booking', id: 'product-booking', index: true },
  { path: 'booking/:concern', id: 'booking-:concern' },
  { path: 'booking/schedule', id: 'booking-schedule', screen: 'booking/schedule/?location_id', index: true },
  { path: 'booking/schedule/:weekday', id: 'booking-schedule-:weekday', screen: 'booking/schedule/?location_id/:weekday' },
  { path: 'cancellation', id: 'product-cancellation', index: true },
  { path: 'cancellation/:period', id: 'product-cancellation-policy' },
  { path: 'check-in-method', id: 'product-check-in-method', index: true },
  { path: 'check-in-method/instructions', id: 'product-check-in-instructions' },
  { path: 'check-in-method/method', id: 'product-check-in-method-choice' },
  { path: 'checkout-instructions', id: 'product-checkout-instructions', index: true },
  { path: 'checkout-instructions/:task', id: 'product-checkout-instruction' },
  { path: 'checkout-instructions/add', id: 'product-checkout-instruction-choices', index: true },
  { path: 'collections', id: 'product-collections', field: true, index: true, column: 'leaf' },
  { path: 'description', id: 'product-description', field: true, index: true, column: 'leaf' },
  { path: 'description/:section', id: 'product-description-section' },
  { path: 'directions', id: 'product-directions' },
  { path: 'guest-safety', id: 'product-guest-safety', index: true },
  { path: 'guest-safety/:section', id: 'product-guest-safety-section' },
  { path: 'guests', id: 'product-guests' },
  { path: 'house-manual', id: 'product-house-manual' },
  { path: 'house-rules', id: 'product-house-rules', index: 'when-open' },
  { path: 'house-rules/additional-rules', id: 'product-additional-rules', screen: 'additional-rules' },
  { path: 'house-rules/arrival-time', id: 'product-arrival-time' },
  { path: 'internal-name', id: 'product-internal-name' },
  { path: 'kind', id: 'product-kind', field: true },
  { path: 'location', id: 'product-location', index: true },
  { path: 'location/:field', id: 'product-location-description' },
  { path: 'location/address', id: 'location-address' },
  { path: 'location/sharing', id: 'location-sharing' },
  { path: 'locations', id: 'product-locations', field: true, index: true },
  { path: 'locations/:location_id', id: 'product-location', field: true },
  { path: 'members', id: 'product-members', index: true },
  { path: 'name', id: 'product-name', field: true },
  { path: 'options', id: 'product-options' },
  { path: 'order-url', id: 'product-order-url', field: true },
  { path: 'page', id: 'product-page' },
  { path: 'photo', id: 'product-photo', index: true },
  { path: 'photo/add', id: 'product-photo-add' },
  { path: 'photo/additional-photos', id: 'product-additional-photos', index: true },
  { path: 'photo/gallery/:asset_id', id: 'product-gallery-photo' },
  { path: 'photo/gallery/add', id: 'product-gallery-add' },
  { path: 'photo/photos', id: 'product-all-photos', index: true },
  { path: 'photo/photos/:photo_id', id: 'product-photo-detail', index: true },
  { path: 'photo/photos/:photo_id/order', id: 'product-photo-order' },
  { path: 'photo/photos/:photo_id/room', id: 'product-photo-room' },
  { path: 'photo/rooms/:room_id', id: 'product-photo-room-index', index: true },
  { path: 'photo/rooms/:room_id/accessibility', id: 'product-room-accessibility', index: true },
  { path: 'photo/rooms/:room_id/accessibility/:feature', id: 'product-room-accessibility-feature' },
  { path: 'photo/rooms/:room_id/add', id: 'product-room-photo-add' },
  { path: 'photo/rooms/:room_id/amenities', id: 'product-room-amenities' },
  { path: 'photo/rooms/:room_id/beds', id: 'product-room-beds' },
  { path: 'photo/rooms/:room_id/privacy', id: 'product-room-privacy' },
  { path: 'photo/rooms/add', id: 'product-room-add' },
  { path: 'price', id: 'product-price', index: true },
  { path: 'price/amounts/:product_variant_id', id: 'product-amount', screen: 'price/amounts/:product_variant_id/?location_id' },
  { path: 'property-type', id: 'product-property-type' },
  { path: 'publication', id: 'product-publication', field: true, index: true, column: 'leaf' },
  // An offering's booking questions are the shared form-questions screens, owned by the booking.
  { path: 'questions', id: 'product-questions', index: true },
  { path: 'questions/copy', id: 'product-questions-copy' },
  { path: 'questions/:question_id', id: 'product-question' },
  { path: 'publication/availability', id: 'product-availability', field: true },
  { path: 'publication/visibility', id: 'product-visibility', field: true },
  { path: 'rooms', id: 'product-rooms' },
  { path: 'security-deposit', id: 'product-security-deposit' },
  { path: 'shipping', id: 'product-shipping' },
  { path: 'team', id: 'product-team', index: true },
  { path: 'team/access/:member_id', id: 'product-team-access' },
  { path: 'team/cleaning', id: 'product-team-cleaning', index: true },
  { path: 'team/cleaning/:member_id', id: 'product-team-cleaner' },
  { path: 'team/host', id: 'product-team-host' },
  { path: 'turnover-checklist', id: 'product-turnover-checklist', index: true },
  { path: 'turnover-checklist/:item_id', id: 'product-turnover-item' },
  { path: 'turnover-checklist/add', id: 'product-turnover-item-add' },
  { path: 'turnover-checklist/copy', id: 'product-turnover-copy' },
  { path: 'turnover-checklist/order/:item_id', id: 'product-turnover-order' },
  { path: 'wifi', id: 'product-wifi' },
]

const routePath = (path: string) => path.replace(/:(\w+)/g, ':$1()')
const routeName = (path: string) => `${NAME}-${path.replace(/:/g, '').replace(/\//g, '-')}`

/**
 * The product editor's screens are route records over one page. A screen is a child of the nearest screen whose path begins its own,
 * so the nesting is the panel chain: its parent pane and its Back are that record.
 */
export function mountProductScreens(pages: PageNode[], page: string): void {
  const product = nodeAt(pages, PRODUCT_PATH)
  if (!product) throw new Error('The product editor page could not be mounted')
  const nodes = new Map<string, PageNode>()
  for (const entry of PRODUCT_SCREENS) {
    nodes.set(entry.path, { path: routePath(entry.path), name: routeName(entry.path), file: page, meta: { layout: 'dashboard', productScreen: entry } })
  }
  for (const entry of PRODUCT_SCREENS) {
    const parent = [...nodes.keys()].filter(path => entry.path.startsWith(`${path}/`)).sort((a, b) => b.length - a.length)[0]
    const node = nodes.get(entry.path)!
    if (!parent) { product.children = [...(product.children ?? []), node]; continue }
    const at = nodes.get(parent)!
    node.path = routePath(entry.path.slice(parent.length + 1))
    at.children = [...(at.children ?? []), node]
  }
  // A screen with an open child and a blank default child is named by the default child, as a directory's index page names it.
  const blank = product.children?.find(child => child.path === '')
  const locations = nodes.get('locations')
  if (!blank?.file || !locations) throw new Error('The product editor pages could not be mounted')
  locations.children = [{ path: '', name: routeName('locations-index'), file: blank.file, meta: { layout: 'dashboard' } }, ...locations.children ?? []]
  delete locations.name
}
