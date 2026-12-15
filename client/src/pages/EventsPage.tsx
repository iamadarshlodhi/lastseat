import EventCard from '../components/EventCard'
import { useEvents } from '../events'
import { describeError } from '../errors'

export default function EventsPage() {
  const { data: events, isLoading, isError, error, refetch } = useEvents()

  return (
    <div>
      <h1 className="mb-6 text-2xl font-bold text-slate-900">Upcoming events</h1>

      {isLoading && (
        <div className="grid gap-4 sm:grid-cols-2" aria-busy="true">
          {[1, 2].map((n) => (
            <div key={n} className="h-32 animate-pulse rounded-lg bg-slate-200" />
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

      {events && events.length === 0 && (
        <p className="text-slate-500">No events yet.</p>
      )}

      {events && events.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {events.map((event) => (
            <EventCard key={event.id} event={event} />
          ))}
        </div>
      )}
    </div>
  )
}