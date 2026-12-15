// Error thrown for any non-2xx response. Carries the status and Retry-After
// so pages can show messages like "too many attempts, try again in 60 s".
export class ApiError extends Error {
  status: number
  retryAfter: number | null

  constructor(status: number, message: string, retryAfter: number | null) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

type ApiOptions = {
  method?: string
  body?: unknown
}

// Paths are relative to /api, for example api('/auth/me').
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const hasBody = options.body !== undefined

  const res = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    body: hasBody ? JSON.stringify(options.body) : undefined,
    credentials: 'include', // send and receive the login cookie
  })

  if (res.status === 204) {
    return undefined as T
  }

  const data = await res.json().catch(() => null)

  if (!res.ok) {
    const retryAfter = res.headers.get('Retry-After')
    throw new ApiError(
      res.status,
      data?.error ?? 'Something went wrong',
      retryAfter ? Number(retryAfter) : null,
    )
  }

  return data as T
}