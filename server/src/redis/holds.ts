// Key format and TTL live in one place so every route uses the same ones.
export function holdKey(eventId: number | string, seatId: number | string): string {
  return `hold:${eventId}:${seatId}`;
}

export function holdTtlSeconds(): number {
  return Number(process.env.HOLD_TTL_SECONDS) || 600;
}