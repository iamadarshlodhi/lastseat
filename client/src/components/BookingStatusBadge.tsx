export default function BookingStatusBadge({
  status,
}: {
  status: 'confirmed' | 'cancelled'
}) {
  const styles =
    status === 'confirmed'
      ? 'bg-green-100 text-green-800'
      : 'bg-slate-200 text-slate-600'

  return (
    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${styles}`}>
      {status === 'confirmed' ? 'Confirmed' : 'Cancelled'}
    </span>
  )
}