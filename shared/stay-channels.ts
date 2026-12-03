export const STAY_CHANNELS = ['airbnb', 'vrbo', 'booking_com', 'direct'] as const
export type StayChannel = typeof STAY_CHANNELS[number]

export const STAY_CHANNEL_LABELS: Record<StayChannel, string> = { airbnb: 'Airbnb', vrbo: 'Vrbo', booking_com: 'Booking.com', direct: 'Direct' }
export const STAY_CHANNEL_COLORS: Record<StayChannel, string> = { airbnb: '#FF385C', vrbo: '#245ABC', booking_com: '#003580', direct: '#1F2547' }
