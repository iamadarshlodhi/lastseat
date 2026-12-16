import { Link } from 'react-router'
import BookingStatusBadge from '../components/BookingStatusBadge'
import { useBookings } from '../bookings'
import { describeError } from '../errors'
import { formatDateTime } from '../format'

export default function BookingsPage() {
  const { data: bookings, isLoading, isError, error, refetch } = useBookings()

  return (
    <div>
      <h1 className="mb-6 text-2xl font-bold text-slate-900">My bookings</h1>

      {isLoading && (
        <div className="space-y-3" aria-busy="true">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-24 animate-pulse rounded-lg bg-slate-200" />
          ))}
        </div>
      )}

      {isError && (
        <div role="alert" className="rounded-md bg-red-50 p-4 text-red-700">
          <p>{describeError(error)}</p>
          <button onClick={() => refetch()} className="mt-2 text-sm font-medium underline">
            Try again
          </button>
        </div>
      )}

      {bookings && bookings.length === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center">
          <p className="text-slate-600">You have no bookings yet.</p>
          <Link to="/" className="mt-2 inline-block font-medium text-slate-900 underline">
            Browse events
          </Link>
        </div>
      )}

      {bookings && bookings.length > 0 && (
        <ul className="space-y-3">
          {bookings.map((booking) => (
            <li key={booking.id}>
              <Link
                to={`/bookings/${booking.id}`}
                className="block rounded-lg border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-400"
              >
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-semibold text-slate-900">{booking.event_name}</p>
                    <p className="text-sm text-slate-600">
                      {booking.venue} · {formatDateTime(booking.starts_at)}
                    </p>
                    <p className="mt-1 text-sm text-slate-700">Seat {booking.seat_label}</p>
                  </div>
                  <BookingStatusBadge status={booking.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}