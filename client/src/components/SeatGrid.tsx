import type { Seat } from '../types'

type Props = {
  seats: Seat[]
  myHeldIds: Set<number>
  selectedIds: Set<number>
  canSelect: boolean
  onToggle: (seatId: number) => void
}

type SeatView = { seat: Seat; id: number; number: string }

const STYLES = {
  available: 'border-slate-300 bg-white text-slate-700 hover:border-slate-900',
  selected: 'border-slate-900 bg-slate-900 text-white',
  mine: 'border-blue-600 bg-blue-600 text-white',
  held: 'border-amber-400 bg-amber-200 text-amber-900',
  booked: 'border-slate-300 bg-slate-300 text-slate-500',
}

const DESCRIPTIONS: Record<SeatState, string> = {
  available: 'available',
  selected: 'selected',
  mine: 'held by you',
  held: 'held by someone else',
  booked: 'booked',
}

type SeatState = keyof typeof STYLES

// Labels like A1..Y20 become rows. Anything else falls back to one flat grid.
function groupIntoRows(seats: Seat[]): { row: string; seats: SeatView[] }[] {
  const rows = new Map<string, SeatView[]>()
  for (const seat of seats) {
    const match = /^([A-Za-z]+)(\d+)$/.exec(seat.label)
    const row = match ? match[1] : ''
    const number = match ? match[2] : seat.label
    const list = rows.get(row) ?? []
    list.push({ seat, id: Number(seat.id), number })
    rows.set(row, list)
  }
  return [...rows.entries()].map(([row, list]) => ({ row, seats: list }))
}

function stateOf(view: SeatView, myHeldIds: Set<number>, selectedIds: Set<number>): SeatState {
  if (view.seat.status === 'booked') return 'booked'
  if (view.seat.status === 'held') return myHeldIds.has(view.id) ? 'mine' : 'held'
  return selectedIds.has(view.id) ? 'selected' : 'available'
}

export default function SeatGrid({ seats, myHeldIds, selectedIds, canSelect, onToggle }: Props) {
  const rows = groupIntoRows(seats)

  return (
    <div className="overflow-x-auto">
      <div className="min-w-max">
        <div className="mx-auto mb-4 w-2/3 rounded bg-slate-200 py-1 text-center text-xs uppercase tracking-wide text-slate-500">
          Stage
        </div>

        <div className="space-y-1">
          {rows.map(({ row, seats: rowSeats }) => (
            <div key={row} className="flex items-center gap-1">
              <span className="w-6 shrink-0 text-center text-xs font-medium text-slate-500">
                {row}
              </span>
              {rowSeats.map((view) => {
                const state = stateOf(view, myHeldIds, selectedIds)
                const selectable = canSelect && (state === 'available' || state === 'selected')
                return (
                  <button
                    key={view.id}
                    type="button"
                    disabled={!selectable}
                    aria-label={`Seat ${view.seat.label}, ${DESCRIPTIONS[state]}`}
                    aria-pressed={state === 'selected'}
                    onClick={() => onToggle(view.id)}
                    className={`h-7 w-7 rounded border text-[10px] font-medium ${STYLES[state]} ${
                      selectable ? '' : 'cursor-not-allowed'
                    }`}
                  >
                    {view.number}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function SeatLegend() {
  const items: SeatState[] = ['available', 'selected', 'mine', 'held', 'booked']
  return (
    <ul className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {items.map((state) => (
        <li key={state} className="flex items-center gap-1.5">
          <span className={`inline-block h-4 w-4 rounded border ${STYLES[state]}`} />
          {DESCRIPTIONS[state]}
        </li>
      ))}
    </ul>
  )
}