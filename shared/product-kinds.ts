/** Named product facts shared by validation, CMS, MCP, localization, templates and the native catalog renderer. */
export const PRODUCT_KINDS = ['dish', 'experience', 'service', 'stay', 'table', 'item'] as const
export const PERSONAL_BOOKING_KINDS = ['service', 'experience'] as const satisfies readonly (typeof PRODUCT_KINDS)[number][]
