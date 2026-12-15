import { Link } from 'react-router'
import { formatDateTime } from '../format'
import type { EventListItem } from '../events'

export default function EventCard({ event }: { event: EventListItem }) {
  return (
    <Link
      to={`/events/${event.id}`}
      className="block rounded-lg border border-slate-200 bg-white p-5 shadow-sm transition hover:border-slate-400 hover:shadow"
    >
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-lg font-semibold text-slate-900">{event.name}</h2>
        <span
          className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            event.onSale ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'
          }`}
        >
          {event.onSale ? 'On sale' : 'Not yet on sale'}
        </span>
      </div>
      <p className="mt-1 text-slate-600">{event.venue}</p>
      <p className="mt-3 text-sm text-slate-500">{formatDateTime(event.starts_at)}</p>
      <p className="text-sm text-slate-500">{event.total_seats} seats</p>
    </Link>
  )
}