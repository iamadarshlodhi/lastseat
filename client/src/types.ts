export type User = {
  id: string
  email: string
  created_at?: string
}

export type EventSummary = {
  id: string
  name: string
  venue: string
  starts_at: string
  sale_opens_at: string
  total_seats: number
  created_at: string
}

export type EventDetail = EventSummary & {
  available_seats: number
}

// 'held' means held by someone (maybe me). Whether it is mine comes from /holds/me.
export type Seat = {
  id: string
  event_id: string
  label: string
  status: 'available' | 'held' | 'booked'
}

export type Hold = {
  eventId: number
  seatId: number
  expiresAt: string
}

export type Booking = {
  id: string
  user_id: string
  event_id: string
  seat_id: string
  status: 'confirmed' | 'cancelled'
  created_at: string
}

// A hold of mine on the current event, with its seat label for display.
export type HeldSeat = {
  seatId: number
  label: string
  expiresAt: string
}

// A booking as returned by GET /bookings and GET /bookings/:id.
export type BookingDetail = {
  id: string
  status: 'confirmed' | 'cancelled'
  created_at: string
  event_id: string
  event_name: string
  venue: string
  starts_at: string
  seat_id: string
  seat_label: string
}