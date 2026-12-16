import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import type { BookingDetail } from './types'

export function useBookings() {
  return useQuery({
    queryKey: ['bookings'],
    queryFn: async () =>
      (await api<{ bookings: BookingDetail[] }>('/bookings')).bookings,
  })
}

export function useBooking(id: string) {
  return useQuery({
    queryKey: ['bookings', id],
    queryFn: async () =>
      (await api<{ booking: BookingDetail }>(`/bookings/${id}`)).booking,
  })
}

export function useCancelBooking() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      api<{ booking: unknown }>(`/bookings/${id}/cancel`, { method: 'POST' }),
    // Cancelling frees a seat, so the bookings, the seat map and the seat
    // count on the event page are all out of date. Reload them all.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['bookings'] }),
        queryClient.invalidateQueries({ queryKey: ['seats'] }),
        queryClient.invalidateQueries({ queryKey: ['event'] }),
      ]),
  })
}