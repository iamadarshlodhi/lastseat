import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { EventSummary } from './types'

export type EventListItem = EventSummary & { onSale: boolean }

export function useEvents() {
  return useQuery({
    queryKey: ['events'],
    queryFn: async (): Promise<EventListItem[]> => {
      const data = await api<{ events: EventSummary[] }>('/events')
      const now = Date.now()
      return data.events.map((event) => ({
        ...event,
        onSale: Date.parse(event.sale_opens_at) <= now,
      }))
    },
  })
}