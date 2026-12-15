import { useState } from 'react'
import { Link } from 'react-router'
import { useBookSeat, useReleaseSeat } from '../seats'
import { describeError } from '../errors'
import { formatRemaining } from '../format'
import { useNow } from '../useNow'
import type { HeldSeat } from '../types'

type Outcome = { label: string; ok: boolean; message: string }

export default function HoldsPanel({ eventId, holds }: { eventId: string; holds: HeldSeat[] }) {
  const now = useNow()
  const release = useReleaseSeat(eventId)
  const book = useBookSeat(eventId)
  const [confirming, setConfirming] = useState(false)
  const [outcomes, setOutcomes] = useState<Outcome[]>([])

  // The booking route takes one seat at a time, so book them one by one and
  // report each result. Some may succeed while others fail.
  async function confirmAll() {
    setConfirming(true)
    setOutcomes([])
    const results: Outcome[] = []
    for (const hold of holds) {
      try {
        await book.mutateAsync(hold.seatId)
        results.push({ label: hold.label, ok: true, message: 'booked' })
      } catch (err) {
        results.push({ label: hold.label, ok: false, message: describeError(err) })
      }
    }
    setOutcomes(results)
    setConfirming(false)
  }

  if (holds.length === 0 && outcomes.length === 0) {
    return null
  }

  return (
    <div className="mt-6 rounded-lg border border-slate-200 bg-white p-4">
      {holds.length > 0 && (
        <>
          <h2 className="mb-3 text-lg font-semibold text-slate-900">Your held seats</h2>
          <ul className="divide-y divide-slate-100">
            {holds.map((hold) => (
              <li key={hold.seatId} className="flex items-center justify-between py-2">
                <span className="font-medium text-slate-900">Seat {hold.label}</span>
                <span className="flex items-center gap-4">
                  <span className="text-sm tabular-nums text-slate-600">
                    {formatRemaining(Date.parse(hold.expiresAt) - now)} left
                  </span>
                  <button
                    type="button"
                    onClick={() => release.mutate(hold.seatId)}
                    disabled={release.isPending || confirming}
                    className="text-sm text-slate-600 underline disabled:opacity-50"
                  >
                    Release
                  </button>
                </span>
              </li>
            ))}
          </ul>

          {release.isError && (
            <p role="alert" className="mt-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {describeError(release.error)}
            </p>
          )}

          <button
            type="button"
            onClick={confirmAll}
            disabled={confirming}
            className="mt-4 rounded-md bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            {confirming
              ? 'Booking...'
              : `Confirm booking (${holds.length} seat${holds.length === 1 ? '' : 's'})`}
          </button>
        </>
      )}

      {outcomes.length > 0 && (
        <div className={holds.length > 0 ? 'mt-4 border-t border-slate-100 pt-4' : ''}>
          <h2 className="mb-2 text-lg font-semibold text-slate-900">Result</h2>
          <ul className="space-y-1 text-sm">
            {outcomes.map((outcome) => (
              <li key={outcome.label} className={outcome.ok ? 'text-green-700' : 'text-red-700'}>
                Seat {outcome.label}: {outcome.message}
              </li>
            ))}
          </ul>
          {outcomes.some((outcome) => outcome.ok) && (
            <Link to="/bookings" className="mt-2 inline-block text-sm font-medium text-slate-900 underline">
              View my bookings
            </Link>
          )}
        </div>
      )}
    </div>
  )
}