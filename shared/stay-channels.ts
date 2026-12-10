export const STAY_CHANNELS = ['airbnb', 'vrbo', 'booking_com', 'direct'] as const
export type StayChannel = typeof STAY_CHANNELS[number]

export const STAY_CHANNEL_LABELS: Record<StayChannel, string> = { airbnb: 'Airbnb', vrbo: 'Vrbo', booking_com: 'Booking.com', direct: 'Direct' }
/** A channel's bar, its own colour deep enough that white words on it are at least 4.5:1; a direct stay is drawn in the dashboard palette's own colours instead. */
export const STAY_CHANNEL_COLORS: Record<Exclude<StayChannel, 'direct'>, string> = { airbnb: '#DE1B47', vrbo: '#245ABC', booking_com: '#003580' }
