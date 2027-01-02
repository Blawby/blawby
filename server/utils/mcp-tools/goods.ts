import { HTTPError } from 'nitro'
import { listGiftVouchers } from '~/server/domain/gift-vouchers'
import { tokenHash } from '~/server/domain/payments/buyer'
import { resolvePublicTenantOrigin } from '~/server/utils/public-base'
import { createOrderCheckout, deleteShippingZone, fulfillOrder, listOrders, listShippingZones, markOrderReady, orderReceiptAccess, readInventoryLevels, readOrder, saveShippingZone, setInventoryLevels, setLocationPickup } from '~/server/domain/goods'
import { assertRoleAllows, assertOrganizationWideAccess, assertProductAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { workspaceOperationsUpdatePermission, workspaceOperationsReadPermission } from '~/utils/organization-access'
import { organizationTool, type McpToolDefinition } from './shared'
import { NOT_HANDLED, requiredString, type McpExecutorContext } from './execution'

const text = { type: 'string' }, nullableText = { type: ['string', 'null'] }, nullableInteger = { type: ['integer', 'null'] }
const level = { type: 'object', properties: { product_variant_id: text, location_id: text, available: { type: 'integer' }, updated_at: text }, required: ['product_variant_id', 'location_id', 'available', 'updated_at'] }
const rateWrite = { type: 'object', properties: {
  id: { ...text, minLength: 1, description: 'Keeps a saved rate; omit for a new one.' },
  name: { ...text, minLength: 1, maxLength: 100, description: 'Such as Thailand Post EMS.' },
  amount: { type: 'integer', minimum: 0, description: 'In minor units.' },
  min_weight_grams: { ...nullableInteger, description: 'At least.' },
  max_weight_grams: { ...nullableInteger, description: 'Less than.' },
  min_subtotal: { ...nullableInteger, description: 'Orders of at least this, e.g. free shipping.' },
  delivery_days_min: { ...nullableInteger, maximum: 365 }, delivery_days_max: { ...nullableInteger, maximum: 365 },
}, required: ['name', 'amount'], additionalProperties: false }
const rate = { type: 'object', properties: { ...rateWrite.properties, id: text, currency: text }, required: ['id', 'name', 'currency', 'amount', 'min_weight_grams', 'max_weight_grams', 'min_subtotal', 'delivery_days_min', 'delivery_days_max'] }
const zone = { type: 'object', properties: { id: text, location_id: text, name: text, countries: { type: 'array', items: text }, updated_at: text, rates: { type: 'array', items: rate } }, required: ['id', 'location_id', 'name', 'countries', 'updated_at', 'rates'] }
const zoneWrite = {
  location_id: { ...text, minLength: 1, description: 'The location it ships from.' },
  name: { ...text, minLength: 1, maxLength: 100 },
  countries: { type: 'array', minItems: 1, maxItems: 250, items: { ...text, pattern: '^[A-Za-z]{2}$' }, description: 'ISO 3166-1 alpha-2; one zone each per location.' },
  rates: { type: 'array', maxItems: 20, items: rateWrite, description: 'Replaces all rates.' },
  updated_at: { ...text, minLength: 1, description: 'Required to replace; from list_shipping_zones.' },
}
const line = { type: 'object', properties: { id: text, product_id: text, product_variant_id: text, title: text, variant_title: nullableText, sku: nullableText, quantity: { type: 'integer' }, unit_amount: { type: 'integer' }, made_to_order_quantity: { type: 'integer' }, stock_taken: { type: 'integer', description: 'Units taken from the location’s stock when paid; given back if the order is cancelled.' } },
  required: ['id', 'product_id', 'product_variant_id', 'title', 'variant_title', 'sku', 'quantity', 'unit_amount', 'made_to_order_quantity', 'stock_taken'] }
const order = { type: 'object', properties: {
  id: text, number: { type: 'integer' }, status: { type: 'string', enum: ['paid', 'cancelled'] }, conversation_id: nullableText, location_id: text, location_title: text,
  delivery_method: { type: 'string', enum: ['shipping', 'pickup', 'email'] }, shipping_details: { type: ['object', 'null'] }, shipping_rate_name: nullableText, shipping_amount: { type: 'integer' },
  currency: text, subtotal_amount: { type: 'integer' }, ship_by: nullableText, carrier: nullableText, tracking_number: nullableText, tracking_url: nullableText,
  ready_at: { ...nullableText, description: 'When the business marked the order ready for pickup.' }, fulfilled_at: nullableText, paid_at: nullableText, created_at: text, guest: { type: ['object', 'null'] }, payment: { type: ['object', 'null'] }, lines: { type: 'array', items: line },
}, required: ['id', 'number', 'status', 'conversation_id', 'location_id', 'delivery_method', 'currency', 'subtotal_amount', 'ship_by', 'ready_at', 'fulfilled_at', 'lines'] }

export const GOODS_TOOLS: McpToolDefinition[] = [
  organizationTool({ name: 'list_gift_vouchers', domain: 'goods', minimumRole: 'admin', requiredPermissions: { payments: ['read'] },
    description: 'Read sold gift vouchers and amounts redeemed and outstanding in minor units. Supply voucher_id for one voucher.',
    inputSchema: { voucher_id: text },
    outputSchema: { type: 'object', properties: { vouchers: { type: 'array', items: { type: 'object', properties: {
      id: text, order_id: text, title: text, location_id: text, eligible_product_id: nullableText, currency: text,
      amount: { type: 'integer' }, balance: { type: 'integer' }, redeemed: { type: 'integer' }, refunded: { type: 'integer', description: 'Value a refund of the sale took back.' },
      disputed: { enum: [0, 1], description: '1 while the sale is disputed; the voucher cannot be spent.' },
    } } } }, required: ['vouchers'] } }),
  organizationTool({ name: 'start_gift_voucher_checkout', domain: 'goods', minimumRole: 'admin', requiredPermissions: { payments: ['read'] },
    description: 'Prepare a voucher order at the selected location and return its checkout link. The buyer reviews and pays on that page.',
    inputSchema: { product_variant_id: text, location_id: text, quantity: { type: 'integer', minimum: 1, maximum: 99 },
      guest_name: text, guest_email: text, recipient_email: text, gift_message: text, idempotency_key: { ...text, minLength: 1, maxLength: 200 } },
    required: ['product_variant_id', 'location_id', 'quantity', 'guest_name', 'guest_email', 'recipient_email', 'idempotency_key'],
    outputSchema: { type: 'object', properties: { checkout_url: text }, required: ['checkout_url'] } }),

  organizationTool({ name: 'get_inventory', domain: 'goods', minimumRole: 'member', description: 'Read a physical item’s stock by variant and location. inventory_policy continue keeps selling past zero.',
    inputSchema: { product_id: { ...text, minLength: 1 } }, required: ['product_id'],
    outputSchema: { type: 'object', properties: { levels: { type: 'array', items: level } }, required: ['levels'] } }),
  organizationTool({ name: 'set_inventory', domain: 'goods', minimumRole: 'member', description: 'Set how many of each variant are in stock at a location: the count, not a change.',
    inputSchema: { product_id: { ...text, minLength: 1 }, levels: { type: 'array', minItems: 1, maxItems: 300, items: { type: 'object', properties: { product_variant_id: { ...text, minLength: 1 }, location_id: { ...text, minLength: 1 }, available: { type: 'integer', minimum: 0, maximum: 1000000 } }, required: ['product_variant_id', 'location_id', 'available'], additionalProperties: false } } },
    required: ['product_id', 'levels'],
    outputSchema: { type: 'object', properties: { levels: { type: 'array', items: level } }, required: ['levels'] } }),
  organizationTool({ name: 'list_shipping_zones', domain: 'goods', minimumRole: 'admin', description: 'List shipping zones: the countries each location ships to and the rates.',
    outputSchema: { type: 'object', properties: { zones: { type: 'array', items: zone } }, required: ['zones'] } }),
  organizationTool({ name: 'save_shipping_zone', domain: 'goods', minimumRole: 'admin', description: 'Create a shipping zone, or with shipping_zone_id replace its countries and all its rates.',
    inputSchema: { shipping_zone_id: { ...text, minLength: 1, description: 'Omit to create a zone.' }, ...zoneWrite }, required: ['location_id', 'name', 'countries', 'rates'],
    outputSchema: { type: 'object', properties: { zone }, required: ['zone'] } }),
  organizationTool({ name: 'delete_shipping_zone', domain: 'goods', minimumRole: 'admin', description: 'Delete a shipping zone and its rates. Its countries can no longer order shipping from that location.',
    inputSchema: { shipping_zone_id: { ...text, minLength: 1 } }, required: ['shipping_zone_id'],
    outputSchema: { type: 'object', properties: { success: { type: 'boolean' } }, required: ['success'] } }),
  organizationTool({ name: 'set_pickup', domain: 'goods', minimumRole: 'admin', description: 'Turn free pickup for orders at a location on or off.',
    inputSchema: { location_id: { ...text, minLength: 1 }, pickup_enabled: { type: 'boolean' } }, required: ['location_id', 'pickup_enabled'],
    outputSchema: { type: 'object', properties: { success: { type: 'boolean' } }, required: ['success'] } }),
  organizationTool({ name: 'list_orders', domain: 'goods', minimumRole: 'member', requiredPermissions: workspaceOperationsReadPermission, description: 'List up to 200 orders, newest first. open means not yet shipped or collected. Write to the buyer in the order’s conversation_id.',
    inputSchema: { open: { type: 'boolean' }, conversation_id: { ...text, minLength: 1, description: 'Read the one order a conversation is about.' } },
    outputSchema: { type: 'object', properties: { orders: { type: 'array', items: order } }, required: ['orders'] } }),
  organizationTool({ name: 'mark_order_ready', title: 'Mark pickup ready and notify the buyer', domain: 'goods', minimumRole: 'member', requiredPermissions: workspaceOperationsUpdatePermission,
    description: 'Mark a paid pickup order ready and tell the buyer. When it is collected, use fulfill_order.',
    inputSchema: { order_id: { ...text, minLength: 1 } }, required: ['order_id'],
    outputSchema: { type: 'object', properties: { order }, required: ['order'] } }),
  organizationTool({ name: 'fulfill_order', domain: 'goods', minimumRole: 'member', requiredPermissions: workspaceOperationsUpdatePermission, description: 'Mark a paid order shipped (carrier and tracking) or collected, and email the buyer.',
    inputSchema: { order_id: { ...text, minLength: 1 }, carrier: { ...text, maxLength: 100 }, tracking_number: { ...text, maxLength: 100 }, tracking_url: { ...text, maxLength: 500, pattern: '^https://\\S+$' } }, required: ['order_id'],
    outputSchema: { type: 'object', properties: { order }, required: ['order'] } }),
]

export async function handleGoodsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args, organization } = ctx
  if (!GOODS_TOOLS.some(tool => tool.name === toolName)) return NOT_HANDLED
  const { db, env } = organization
  const principal = memberAccessPrincipal(organization.membership, { env, event: ctx.event })
  const organizationId = organization.organizationId
  switch (toolName) {
    case 'list_gift_vouchers': {
      await assertRoleAllows({ ...principal, permissions: { payments: ['read'] } })
      await assertOrganizationWideAccess(db, principal)
      return { vouchers: await listGiftVouchers(db, organizationId, typeof args.voucher_id === 'string' ? args.voucher_id : undefined) }
    }
    case 'start_gift_voucher_checkout': {
      await assertRoleAllows({ ...principal, permissions: { payments: ['read'] } })
      await assertOrganizationWideAccess(db, principal)
      const origin = await resolvePublicTenantOrigin(db, env, organizationId)
      if (!origin) throw new HTTPError({ statusCode: 409, message: 'The business website must be published to sell a gift voucher' })
      const purchase = await createOrderCheckout(db, env, {
        organizationId, buyerUserId: null,
        lines: [{ product_variant_id: args.product_variant_id, quantity: args.quantity }],
        delivery: { method: 'email', location_id: args.location_id }, shipping_details: null,
        guest: { name: args.guest_name, email: args.guest_email, phone: null },
        recipient_email: args.recipient_email, gift_message: args.gift_message, note: null, origin: null,
        idempotencyKey: await tokenHash(JSON.stringify([principal.userId, requiredString(args, 'idempotency_key')])),
      })
      const url = new URL(purchase.pay_path, origin)
      url.hash = purchase.purchase_claim
      return { checkout_url: url.href }
    }
    case 'get_inventory': {
      const productId = requiredString(args, 'product_id')
      await assertProductAccess(db, { ...principal, productId })
      return { levels: await readInventoryLevels(db, organizationId, productId) }
    }
    case 'set_inventory': {
      const productId = requiredString(args, 'product_id')
      await assertProductAccess(db, { ...principal, productId, patch: args })
      return { levels: await setInventoryLevels(db, { organizationId, productId, actorId: principal.userId, levels: args.levels as never }) }
    }
    case 'list_orders': {
      const receipt = await orderReceiptAccess(principal)
      if (typeof args.conversation_id === 'string') {
        const found = await readOrder(db, organizationId, { conversationId: args.conversation_id })
        // `open` keeps only orders still to send, as the list does.
        const listed = found && (args.open === true ? found.status === 'paid' && !found.fulfilled_at && found.delivery_method !== 'email' : found.status !== 'pending' && found.status !== 'released')
        return { orders: listed ? [receipt.project(found)] : [] }
      }
      return { orders: (await listOrders(db, organizationId, args.open === true)).map(receipt.project) }
    }
    case 'fulfill_order': {
      const receipt = await orderReceiptAccess(principal)
      const order = await fulfillOrder(db, env, { organizationId, orderId: requiredString(args, 'order_id'), actorId: principal.userId,
        carrier: args.carrier, tracking_number: args.tracking_number, tracking_url: args.tracking_url })
      return { order: receipt.project(order) }
    }
    case 'mark_order_ready': {
      const receipt = await orderReceiptAccess(principal)
      const order = await markOrderReady(db, { organizationId, orderId: requiredString(args, 'order_id'), actorId: principal.userId })
      return { order: receipt.project(order) }
    }
    default: break
  }
  await assertOrganizationWideAccess(db, principal)
  switch (toolName) {
    case 'list_shipping_zones': return { zones: await listShippingZones(db, organizationId) }
    case 'save_shipping_zone': return { zone: await saveShippingZone(db, organizationId, typeof args.shipping_zone_id === 'string' ? args.shipping_zone_id : null, args) }
    case 'delete_shipping_zone': await deleteShippingZone(db, organizationId, requiredString(args, 'shipping_zone_id')); return { success: true }
    case 'set_pickup': await setLocationPickup(db, organizationId, requiredString(args, 'location_id'), args.pickup_enabled as boolean); return { success: true }
    default: return NOT_HANDLED
  }
}
