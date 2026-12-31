/** The day's allowance of Chief's models and voice, used up: until when, and how that is said. Loads nothing. */
const LONG_MS = 10 * 60_000

/** When it is over: 429 with a retry-after of ten minutes or more, in seconds or as a date. Undefined: it is only busy, or something else. */
export function usedUntil(status: number, retryAfter: string | null, now = Date.now()): number | undefined {
  if (status !== 429 || !retryAfter) return undefined
  const until = /^\d+$/.test(retryAfter.trim()) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter)
  return until - now >= LONG_MS ? until : undefined
}

export function usedUpSaid(tongue: 'en' | 'vi', { until, isUnsent }: { until: number; isUnsent?: boolean }): string {
  const hour = new Date(until).getHours(), vi = tongue === 'vi'
  const said = vi ? `[sorry] Hôm nay dùng hết hạn mức rồi. ${hour} giờ sáng trả lời lại được.` : `[sorry] Today's limit is used up. I can answer again at ${hour} in the morning.`
  return isUnsent ? `${vi ? '[sorry] Chưa gửi được.' : '[sorry] That is not sent.'} ${said}` : said
}
