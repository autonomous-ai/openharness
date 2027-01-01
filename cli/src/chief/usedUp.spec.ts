import { afterEach, describe, expect, it } from 'vitest'
import { AWAY, inPlaceOf, STANDBY } from './standby.js'
import { kindSaid, limitIn, limitOf, listenedOutSaid, usedUntil, usedUpSaid, usedUpTexts } from './usedUp.js'

const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 31, 10, 34), MIDNIGHT = Date.UTC(2027, 0, 1)
const zone = process.env.TZ
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })

describe('the day\'s allowance is used up', () => {
  it.each<[string, number, string | null | undefined, number | undefined]>([
    ['hours, in seconds', 429, '48360', NOW + 48_360_000], ['hours, as a date', 429, new Date(MIDNIGHT).toUTCString(), MIDNIGHT], ['ten minutes', 429, '600', NOW + 600_000], ['more than a day', 429, '9999999', NOW + DAY],
    ['a busy moment', 429, '2', undefined], ['nine minutes', 429, '540', undefined], ['no time', 429, null, undefined], ['an empty one', 429, ' ', undefined], ['no time at all', 429, 'later', undefined], ['another refusal', 503, '48360', undefined], ['a date that is past', 429, new Date(NOW - DAY).toUTCString(), undefined],
  ])('is told by a refusal with %s, or is not', (_what, status, after, until) => { expect(usedUntil(status, after, NOW)).toBe(until) })

  // Each server has words of its own for it, and some a wait in them alone (2027-01-01).
  it.each<[string, string, string | null, ReturnType<typeof limitIn>]>([
    ['a minute, with its wait', 'Rate limit reached on tokens per minute (TPM): Limit 6000, Used 5990.', '20', { kind: 'minute', waitMs: 20_000 }],
    ['a minute, with its wait in the words', 'Limit on requests per minute. Please try again in 7.5s.', null, { kind: 'minute', waitMs: 7_500 }],
    ['a day, until midnight where no wait is named', '{"error":{"code":"tokens_per_day_exceeded"}}', null, { kind: 'day', until: MIDNIGHT }],
    ['a day, and its hours', 'Daily limit reached', '40000', { kind: 'day', waitMs: 40_000_000, until: NOW + 40_000_000 }],
    ['a day that runs along, in the words', 'tokens per day (TPD): Limit 100000. Please try again in 1h2m3s.', null, { kind: 'day', waitMs: 3_723_000, until: NOW + 3_723_000 }],
    ['a day with only minutes to wait, though it tells of billing', 'tokens per day (TPD). Please try again in 7m12s. Need more today? See https://x.example/billing', null, { kind: 'day', waitMs: 432_000 }],
    ['the credit', 'You exceeded your current quota, please check your plan and billing details.', null, { kind: 'credit' }],
    ['the credit, all of it used', 'Your team has used all available credits.', null, { kind: 'credit' }], ['the credit, exhausted', 'Credits exhausted', null, { kind: 'credit' }],
    ['part of a minute', 'Try again in 1.5 minutes', null, { waitMs: 90_000 }], ['a wait behind words that name none', 'Please try again in a few minutes. Retry after 20 seconds.', null, { waitMs: 20_000 }],
    ['the credit, by its code', '{"error":{"type":"insufficient_quota"}}', null, { kind: 'credit' }],
    // Each of these had passed for a credit that is gone, and all of Chief went out for it.
    ['a busy moment, where billing is named', 'Rate limit exceeded, see https://x.example/billing', '3', { waitMs: 3_000 }], ['a busy balancer', 'Too many requests at the load balancer', null, {}],
    ['a minute, which tells of the plan as well', 'You exceeded your current quota, please check your plan and billing details. quotaId: RequestsPerMinutePerProject. Please retry in 22.3s.', null, { kind: 'minute', waitMs: 22_300 }],
    ['a wait, which no credit has', 'You exceeded your current quota.', '20', { waitMs: 20_000 }], ['the credit, in other words', 'Your credit balance is too low', null, { kind: 'credit' }],
    ['a wait in seconds', 'Try again in 60 seconds.', null, { waitMs: 60_000 }], ['a wait after', 'Please retry after 20 seconds', null, { waitMs: 20_000 }], ['a wait in minutes', 'Try again in 2 minutes', null, { waitMs: 120_000 }], ['a wait of no length', 'try again in 500 milliseconds', null, {}],
    ['a minute, beside the limit of the day', '30 requests per minute and 14400 requests per day', null, { kind: 'minute' }],
    ['an hour that is past, and the wait in the words', 'Try again in 9s', new Date(NOW - 5_000).toUTCString(), { waitMs: 9_000 }], ['a day with no time to wait', 'tokens per day', '0', { kind: 'day', until: MIDNIGHT }],
    ['nothing', 'Too many requests', null, {}], ['nothing at all', '', '2', { waitMs: 2_000 }], ['a wait that is none', '', 'later', {}],
  ])('a 429 tells of %s', (_what, text, after, its) => {
    expect(limitIn(429, after, text, NOW)).toEqual(its)
  })
  it('a 402 is the credit whatever it says, and any other answer no limit', () => {
    expect([limitIn(402, null, '', NOW), limitIn(200, '5', 'per minute', NOW), limitIn(529, '5', 'per day', NOW)]).toEqual([{ kind: 'credit' }, undefined, undefined])
  })
  it('a log hears its kind and its wait alone', () => {
    expect([{ kind: 'minute' as const, waitMs: 20_400 }, { kind: 'day' as const, until: MIDNIGHT }, { kind: 'credit' as const }, {}].map(kindSaid)).toEqual(['the limit of a minute, 21 s to wait', 'the limit of a day, no wait named', 'the credit, no wait named', 'no kind named, no wait named'])
  })
  it('is read from a server that never ends its refusal too, and the answer can be given on', async () => {
    const hangs = new Response(new ReadableStream({ start(to) { to.enqueue(new TextEncoder().encode('limit per minute')) } }), { status: 429, headers: { 'retry-after': '20', 'x-own': '1' } }), began = performance.now()
    const { limit, response } = await limitOf(hangs)
    expect([limit, response.status, response.headers.get('x-own'), await response.text()]).toEqual([{ kind: 'minute', waitMs: 20_000 }, 429, '1', 'limit per minute'])
    expect(performance.now() - began).toBeLessThan(1_000)
    const fine = new Response('ok')
    expect(await limitOf(fine)).toEqual({ response: fine })
    expect((await limitOf(new Response(null, { status: 429 }))).limit).toEqual({})
  })

  it.each([
    ['Asia/Ho_Chi_Minh', '7 in the morning', '7 giờ sáng'], ['Asia/Kolkata', '5:30 in the morning', '5 giờ 30 sáng'], ['America/New_York', '7 in the evening', '7 giờ tối'], ['America/Los_Angeles', '4 in the afternoon', '4 giờ chiều'],
    ['UTC', 'midnight', 'nửa đêm'], ['Pacific/Auckland', '1 in the afternoon', '1 giờ chiều'], ['Pacific/Fiji', 'noon', '12 giờ trưa'], ['Europe/Paris', '1 in the morning', '1 giờ sáng'],
  ])('in %s it is over at %s', (tz, en, vi) => {
    process.env.TZ = tz
    for (const off of [0, 60_000, -60_000]) {
      expect(usedUpSaid('en', { until: MIDNIGHT + off })).toBe(`[sorry] I've used up my limit for today. I can answer again at ${en}.`)
      expect(usedUpSaid('vi', { until: MIDNIGHT + off, isUnsent: true })).toBe(`[sorry] Chưa gửi được. [concerned] Hôm nay Chief dùng hết hạn mức rồi. Tới ${vi} mới trả lời tiếp được.`)
    }
    expect([listenedOutSaid('en', MIDNIGHT), listenedOutSaid('vi', MIDNIGHT)]).toEqual([`[sorry] I've used up my listening time for today. I can hear you again at ${en}.`, `[sorry] Hôm nay Chief dùng hết giờ nghe rồi. Tới ${vi} mới nghe tiếp được.`])
    expect(usedUpTexts('en', NOW)).toContain(usedUpSaid('en', { until: MIDNIGHT }))
  })

  it('whatever hour is told, what is said of it is kept as a sound', () => {
    for (const tongue of ['en', 'vi'] as const) for (const isUnsent of [false, true]) for (const until of [undefined, Math.ceil(Date.now() / DAY) * DAY, NOW + 3_600_000]) {
      const text = usedUpSaid(tongue, { until, isUnsent })
      expect(STANDBY[tongue]).toContain(text)
      expect(inPlaceOf(text)).toBe(AWAY[isUnsent ? 'unsentAway' : 'away'][tongue])
    }
    expect(inPlaceOf(AWAY.away.en)).toBeUndefined()
    for (const tongue of ['en', 'vi'] as const) for (const until of [undefined, Math.ceil(Date.now() / DAY) * DAY, NOW + 3_600_000]) expect(STANDBY[tongue]).toContain(listenedOutSaid(tongue, until))
  })
})

describe('a 400', () => {
  const isDown = async (message: string): Promise<boolean | undefined> => (await limitOf(new Response(JSON.stringify({ error: { message } }), { status: 400 }))).isDown
  it.each(["The input is longer than this model's limit of 1 tokens.", 'The limit is 0 tokens.'])('of a server that has no room at all refuses everything: %s', async (words) => { expect(await isDown(words)).toBe(true) })

  it.each([
    'prompt is too long: 210000 tokens > 200000 maximum', "This model's maximum context length is 65,536 tokens. However, you requested 70000 tokens", "The input is longer than this model's limit of 65536 tokens.",
    'messages.3: `tool_use` ids were found without `tool_result` blocks immediately after: toolu_1', 'Content Exists Risk', 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
    'Please reduce the length of the messages or completion.', 'the request exceeds the available context size, try increasing it', 'max_tokens must be at least 1, got -1234', 'too many images: the limit is 4 images', '',
  ])('of what was asked says nothing of the next question: %s', async (words) => { expect(await isDown(words)).toBeUndefined() })
})
