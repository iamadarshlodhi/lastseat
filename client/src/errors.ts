import { ApiError } from './api'

export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) {
      return err.retryAfter
        ? `Too many attempts. Try again in ${err.retryAfter} seconds.`
        : 'Too many attempts. Please try again shortly.'
    }
    return err.message
  }
  return 'Could not reach the server. Check your connection and try again.'
}