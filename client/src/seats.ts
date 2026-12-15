import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { api } from './api'
import type { Booking, EventDetail, Hold, Seat } from './types'

export function useEvent(eventId: string) {
  return useQuery({
    queryKey: ['event', eventId],
    queryFn: async () =>
      (await api<{ event: EventDetail }>(`/events/${eventId}`)).event,
  })
}

// Polled every 5 seconds for now. Session 11 replaces this with live updates.
export function useSeats(eventId: string) {
  return useQuery({
    queryKey: ['seats', eventId],
    queryFn: async () =>
      (await api<{ seats: Seat[] }>(`/events/${eventId}/seats`)).seats,
    refetchInterval: 5000,
  })
}

// Only ask for my holds when I am logged in.
export function useMyHolds(enabled: boolean) {
  return useQuery({
    queryKey: ['my-holds'],
    queryFn: async () => (await api<{ holds: Hold[] }>('/holds/me')).holds,
    enabled,
    refetchInterval: 5000,
  })
}

// After any change, reload everything the page shows.
function refreshSeatData(queryClient: QueryClient, eventId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['seats', eventId] }),
    queryClient.invalidateQueries({ queryKey: ['my-holds'] }),
    queryClient.invalidateQueries({ queryKey: ['event', eventId] }),
    queryClient.invalidateQueries({ queryKey: ['bookings'] }),
  ])
}

export function useHoldSeats(eventId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (seatIds: number[]) =>
      api<{ holds: { seatId: number; expiresAt: string }[] }>(
        `/events/${eventId}/holds`,
        { method: 'POST', body: { seatIds } },
      ),
    // onSettled runs on errors too: a 409 means the map changed, so reload it.
    onSettled: () => refreshSeatData(queryClient, eventId),
  })
}

export function useReleaseSeat(eventId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (seatId: number) =>
      api<void>(`/events/${eventId}/holds/${seatId}`, { method: 'DELETE' }),
    onSettled: () => refreshSeatData(queryClient, eventId),
  })
}

export function useBookSeat(eventId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (seatId: number) =>
      api<{ booking: Booking }>('/bookings', {
        method: 'POST',
        body: { eventId: Number(eventId), seatId },
      }),
    onSettled: () => refreshSeatData(queryClient, eventId),
  })
}