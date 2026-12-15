import { useSyncExternalStore } from 'react'

// One shared one-second clock for every countdown on the page.
let current = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    current = Date.now()
    timer = setInterval(() => {
      current = Date.now()
      listeners.forEach((notify) => notify())
    }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      clearInterval(timer)
    }
  }
}

function getSnapshot() {
  return current
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot)
}