import { Link, NavLink, Outlet, useNavigate } from 'react-router'
import { useLogout, useMe } from '../auth'

const linkClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? 'font-medium text-slate-900' : 'text-slate-600 hover:text-slate-900'

export default function Layout() {
  const { data: user } = useMe()
  const logout = useLogout()
  const navigate = useNavigate()

  async function handleLogout() {
    await logout.mutateAsync()
    navigate('/')
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-y-2 px-4 py-3">
          <div className="flex items-center gap-6">
            <Link to="/" className="text-lg font-bold text-slate-900">
              LastSeat
            </Link>
            <NavLink to="/" end className={linkClass}>
              Events
            </NavLink>
            {user && (
              <NavLink to="/bookings" className={linkClass}>
                My bookings
              </NavLink>
            )}
          </div>

          <div className="flex items-center gap-4 text-sm">
            {user ? (
              <>
                <span className="hidden text-slate-600 sm:inline">{user.email}</span>
                <button
                  onClick={handleLogout}
                  className="rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-100"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <NavLink to="/login" className={linkClass}>
                  Log in
                </NavLink>
                <NavLink
                  to="/signup"
                  className="rounded-md bg-slate-900 px-3 py-1 text-white hover:bg-slate-700"
                >
                  Sign up
                </NavLink>
              </>
            )}
          </div>
        </nav>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}