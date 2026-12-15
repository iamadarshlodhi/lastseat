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