import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from './api'
import type { User } from './types'

// null means "not logged in", which is a normal answer, not an error.
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async (): Promise<User | null> => {
      try {
        const data = await api<{ user: User }>('/auth/me')
        return data.user
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return null
        }
        throw err
      }
    },
    retry: false,
    staleTime: 60_000,
  })
}

type Credentials = { email: string; password: string }

export function useLogin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Credentials) =>
      api<{ user: User }>('/auth/login', { method: 'POST', body }),
    onSuccess: (data) => queryClient.setQueryData(['me'], data.user),
  })
}

export function useSignup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Credentials) =>
      api<{ user: User }>('/auth/signup', { method: 'POST', body }),
    onSuccess: (data) => queryClient.setQueryData(['me'], data.user),
  })
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api<{ message: string }>('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      queryClient.clear() // drop everything cached for the old user
      queryClient.setQueryData(['me'], null)
    },
  })
}