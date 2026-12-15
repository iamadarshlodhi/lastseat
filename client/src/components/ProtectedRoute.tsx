import { Navigate, Outlet, useLocation } from 'react-router'
import { useMe } from '../auth'

export default function ProtectedRoute() {
  const { data: user, isLoading } = useMe()
  const location = useLocation()

  if (isLoading) {
    return <p className="text-slate-500">Loading...</p>
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }

  return <Outlet />
}