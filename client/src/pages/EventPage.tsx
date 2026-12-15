import { useState } from 'react'
import { Link, useParams } from 'react-router'
import HoldsPanel from '../components/HoldsPanel'
import SeatGrid, { SeatLegend } from '../components/SeatGrid'
import { useMe } from '../auth'
import { useEvent, useHoldSeats, useMyHolds, useSeats } from '../seats'
import { describeError } from '../errors'
import { formatDateTime } from '../format'
import { useNow } from '../useNow'
import type { HeldSeat } from '../types'

const MAX_SELECTED = 4

export default function EventPage() {
  const { id = '' } = useParams()
  const { data: user } = useMe()
  const event = useEvent(id)
  const seats = useSeats(id)
  const myHolds = useMyHolds(Boolean(user))
  const holdSeats = useHoldSeats(id)
  const now = useNow()
  const [selected, setSelected] = useState<Set<number>>(new Set())

  if (event.isError) {
    return (
      <div role="alert" className="rounded-md bg-red-50 p-4 text-red-700">
        {describeError(event.error)}
      </div>
    )
  }
  if (seats.isError) {
    return (
      <div role="alert" className="rounded-md bg-red-50 p-4 text-red-700">
        {describeError(seats.error)}
      </div>
    )
  }
  if (!event.data || !seats.data) {
    return <p className="text-slate-500">Loading...</p>
  }

  const labelOf = new Map(seats.data.map((s) => [Number(s.id), s.label]))

  // My holds on this event that have not run out yet. They disappear from the
  // list the moment the countdown reaches zero.
  const activeHolds: HeldSeat[] = (myHolds.data ?? [])
    .filter((h) => String(h.eventId) === id && Date.parse(h.expiresAt) > now)
    .map((h) => ({
      seatId: h.seatId,
      label: labelOf.get(h.seatId) ?? String(h.seatId),
      expiresAt: h.expiresAt,
    }))
  const myHeldIds = new Set(activeHolds.map((h) => h.seatId))

  // Drop selected seats that someone else has taken since I clicked them.
  const availableIds = new Set(
    seats.data.filter((s) => s.status === 'available').map((s) => Number(s.id)),
  )
  const validSelected = new Set([...selected].filter((seatId) => availableIds.has(seatId)))

  function toggle(seatId: number) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(seatId)) {
        next.delete(seatId)
      } else if (next.size < MAX_SELECTED) {
        next.add(seatId)
      }
      return next
    })
  }

  function handleHold() {
    holdSeats.mutate([...validSelected], {
      onSuccess: () => setSelected(new Set()),
    })
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900">{event.data.name}</h1>
        <p className="text-slate-600">
          {event.data.venue} · {formatDateTime(event.data.starts_at)}
        </p>
        <p className="text-sm text-slate-500">
          {event.data.available_seats} of {event.data.total_seats} seats available
        </p>
      </div>

      {!user && (
        <p className="mb-4 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <Link to="/login" state={{ from: `/events/${id}` }} className="font-medium underline">
            Log in
          </Link>{' '}
          to pick and hold seats.
        </p>
      )}

      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <SeatLegend />
        <SeatGrid
          seats={seats.data}
          myHeldIds={myHeldIds}
          selectedIds={validSelected}
          canSelect={Boolean(user)}
          onToggle={toggle}
        />
      </div>

      {user && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-slate-700">
            {validSelected.size === 0
              ? `Pick up to ${MAX_SELECTED} seats.`
              : `Selected: ${[...validSelected].map((seatId) => labelOf.get(seatId)).join(', ')}`}
          </p>
          <button
            type="button"
            onClick={handleHold}
            disabled={validSelected.size === 0 || holdSeats.isPending}
            className="rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            {holdSeats.isPending ? 'Holding...' : 'Hold selected seats'}
          </button>
        </div>
      )}

      {holdSeats.isError && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {describeError(holdSeats.error)}
        </p>
      )}

      {user && <HoldsPanel eventId={id} holds={activeHolds} />}
    </div>
  )
}