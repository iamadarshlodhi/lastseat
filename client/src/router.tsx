import { createBrowserRouter } from 'react-router'
import Layout from './components/Layout'
import ProtectedRoute from './components/ProtectedRoute'
import NotFound from './pages/NotFound'
import LoginPage from './pages/LoginPage'
import SignupPage from './pages/SignupPage'
import EventsPage from './pages/EventsPage'
import EventPage from './pages/EventPage'
import BookingsPage from './pages/BookingsPage'
import BookingDetailPage from './pages/BookingDetailPage'

export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <EventsPage /> },
      { path: '/login', element: <LoginPage /> },
      { path: '/signup', element: <SignupPage /> },
      // Anyone can look at an event; actions on it will ask you to log in.
      { path: '/events/:id', element: <EventPage /> },
      {
        element: <ProtectedRoute />,
        children: [
          { path: '/bookings', element: <BookingsPage /> },
          { path: '/bookings/:id', element: <BookingDetailPage /> },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
])