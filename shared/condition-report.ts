import { z } from 'zod'
import type { StayPhotoRoomType } from './stay-photos'

export const CONDITION_KINDS = ['move_in', 'move_out'] as const
export const CONDITION_RATINGS = ['good', 'cosmetic', 'repair'] as const
export const CONDITION_PHOTO_LIMIT = 8
export type ConditionKind = typeof CONDITION_KINDS[number]
export type ConditionRating = typeof CONDITION_RATINGS[number]

const fixtures = ['blinds', 'ceiling', 'floor', 'lights', 'outlets', 'walls', 'windows']
const bath = ['sink', 'toilet', 'shower', 'mirror', 'exhaust_fan']
const kitchen = ['sink', 'cabinets', 'countertops', 'refrigerator', 'stove', 'oven', 'dishwasher', 'microwave']
const extra: Partial<Record<StayPhotoRoomType, string[]>> = {
  bedroom: ['smoke_detector', 'closet'], living_room: ['smoke_detector'],
  full_bathroom: [...bath, 'bathtub'], half_bathroom: ['sink', 'toilet', 'mirror', 'exhaust_fan'],
  full_kitchen: kitchen, kitchenette: ['sink', 'cabinets', 'countertops', 'refrigerator', 'microwave'],
  laundry_area: ['washer', 'dryer'], garage: ['door', 'shelves'],
}
export const conditionItemsForRoom = (type: StayPhotoRoomType) => [...fixtures, ...extra[type] ?? []]

export const conditionReportItemInput = z.object({
  room: z.string().min(1), item: z.string().min(1).optional(), name: z.string().trim().min(1).max(100).optional(),
  rating: z.enum(CONDITION_RATINGS), note: z.string().trim().max(2000).nullish(),
  cost_minor: z.number().int().nonnegative().max(999999999).nullish(),
  photo_ids: z.array(z.string().min(1)).max(CONDITION_PHOTO_LIMIT).optional(),
})

export const conditionReportCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('select_tenants'), tenant_keys: z.array(z.string()).min(1), version: z.number().int().nonnegative() }),
  z.object({ action: z.literal('confirm_spaces'), rooms: z.array(z.string()).min(1), version: z.number().int().positive() }),
  z.object({ action: z.literal('save_item'), ...conditionReportItemInput.shape, version: z.number().int().positive() }),
  z.object({ action: z.literal('remove_item'), room: z.string().min(1), item: z.string().min(1), version: z.number().int().positive() }),
  z.object({ action: z.literal('submit'), version: z.number().int().positive() }),
])
