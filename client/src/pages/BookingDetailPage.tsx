import { useState } from 'react'
import { Link, useParams } from 'react-router'
import BookingStatusBadge from '../components/BookingStatusBadge'
import { useBooking, useCancelBooking } from '../bookings'
import { ApiError } from '../api'
import { describeError } from '../errors'
import { formatDateTime } from '../format'

export default function BookingDetailPage() {
  const { id = '' } = useParams()
  const { data: booking, isLoading, isError, error } = useBooking(id)
  const cancel = useCancelBooking()
  const [confirming, setConfirming] = useState(false)

  if (isLoading) {
    return <p className="text-slate-500">Loading...</p>
  }

  if (isError || !booking) {
    const notFound =
      error instanceof ApiError && (error.status === 404 || error.status === 400)
    return (
      <div role="alert" className="rounded-md bg-red-50 p-4 text-red-700">
        <p>{notFound ? 'Booking not found.' : describeError(error)}</p>
        <Link to="/bookings" className="mt-2 inline-block text-sm font-medium underline">
          Back to my bookings
        </Link>
      </div>
    )
  }

  function handleCancel() {
    cancel.mutate(booking!.id, { onSettled: () => setConfirming(false) })
  }

  return (
    <div className="mx-auto max-w-xl">
      <Link to="/bookings" className="text-sm text-slate-600 underline">
        Back to my bookings
      </Link>

      <div className="mt-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-xl font-bold text-slate-900">{booking.event_name}</h1>
          <BookingStatusBadge status={booking.status} />
        </div>

        <dl className="mt-4 grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
          <dt className="text-slate-500">Venue</dt>
          <dd className="text-slate-900">{booking.venue}</dd>
          <dt className="text-slate-500">Date</dt>
          <dd className="text-slate-900">{formatDateTime(booking.starts_at)}</dd>
          <dt className="text-slate-500">Seat</dt>
          <dd className="text-slate-900">{booking.seat_label}</dd>
          <dt className="text-slate-500">Booked on</dt>
          <dd className="text-slate-900">{formatDateTime(booking.created_at)}</dd>
          <dt className="text-slate-500">Booking no.</dt>
          <dd className="text-slate-900">#{booking.id}</dd>
        </dl>

        {cancel.isError && (
          <p role="alert" className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {describeError(cancel.error)}
          </p>
        )}

        {booking.status === 'confirmed' && !confirming && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="mt-6 rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
          >
            Cancel booking
          </button>
        )}

        {booking.status === 'confirmed' && confirming && (
          <div className="mt-6 rounded-md bg-amber-50 p-4">
            <p className="text-sm text-amber-900">
              Cancel this booking? Seat {booking.seat_label} goes back on sale for other people.
            </p>
            <div className="mt-3 flex gap-3">
              <button
                type="button"
                onClick={handleCancel}
                disabled={cancel.isPending}
                className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {cancel.isPending ? 'Cancelling...' : 'Yes, cancel booking'}
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={cancel.isPending}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm hover:bg-slate-100 disabled:opacity-50"
              >
                Keep booking
              </button>
            </div>
          </div>
        )}

        {booking.status === 'cancelled' && (
          <div className="mt-6 rounded-md bg-slate-100 p-4 text-sm text-slate-700">
            <p>This booking was cancelled. The seat is available again.</p>
            <Link
              to={`/events/${booking.event_id}`}
              className="mt-2 inline-block font-medium text-slate-900 underline"
            >
              Back to the event
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}