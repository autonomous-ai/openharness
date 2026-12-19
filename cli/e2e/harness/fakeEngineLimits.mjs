// The fake engines' usage limits (fakeEngine.mjs `!limit`): what Claude Code 2.1.351 and Codex 0.178.0 write and say when a
// turn is refused at one. The fields are those of the captures beside src/accounts/stops.spec.ts, and
// src/testing/fakeEngineAccounts.spec.ts holds each to what the product reads in it.
//
//   - `!limit` or `!limit five_hour`: the 5-hour limit, back in 2 hours.
//   - `!limit weekly`: the weekly one, back in 4 days.
//   - `!limit model`: the weekly one of the model that runs, back in 5 days.
//   - `!limit old`: the weekly one as older releases wrote it, its words alone.

const MINUTE = 60, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const AHEAD = { five_hour: 2 * HOUR, weekly: 4 * DAY, model: 5 * DAY, old: 4 * DAY }
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const seconds = (ms) => Math.floor(ms / 1000)

/** Which limit `!limit <asked>` stands for. */
function limitOf(asked) {
  const which = asked || 'five_hour'
  if (!Object.hasOwn(AHEAD, which)) throw new Error(`fake !limit: no such limit, ${which}`)
  return which
}

/** A reset as Claude Code says it, with no zone: its time alone within a day, as on macOS or on Linux with its day. */
function claudeWhen(at, now) {
  const when = new Date(at * 1000), minutes = when.getMinutes()
  const time = `${when.getHours() % 12 || 12}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}${when.getHours() < 12 ? 'am' : 'pm'}`
  if (at - seconds(now) < DAY) return time
  const day = `${MONTHS[when.getMonth()]} ${when.getDate()}`
  if (when.getFullYear() !== new Date(now).getFullYear()) return `${day}, ${when.getFullYear()} at ${time}`
  return process.platform === 'darwin' ? `${day} at ${time}` : `${day}, ${time}`
}

/** Claude Code's name for a model's own limit, and its type. One it has no type for counts in the extra weekly one, as Fable's. */
function claudeModelLimit(model) {
  const family = /opus|sonnet|haiku|fable/.exec(model)?.[0]
  if (!family) throw new Error(`fake !limit model: no family in ${model}`)
  return { name: `${family[0].toUpperCase()}${family.slice(1)}`, type: ['opus', 'sonnet'].includes(family) ? `seven_day_${family}` : 'seven_day_overage_included' }
}

/**
 * Claude Code's refused turn: `text`, what it says; `fields`, what its error line holds beside its message; `when`, the reset
 * as its menu names it; and `waits`, that it goes on by itself then, as it does after the 5-hour limit, with no menu.
 */
export function claudeLimit(asked, model, now = Date.now()) {
  const which = limitOf(asked), resetsAt = seconds(now) + AHEAD[which], when = claudeWhen(resetsAt, now)
  const { name, type } = which === 'model' ? claudeModelLimit(model)
    : which === 'five_hour' ? { name: '5-hour', type: 'five_hour' } : { name: 'weekly', type: 'seven_day' }
  const line = `You've hit your ${name} limit · resets ${when} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`
  const text = type === 'seven_day_overage_included'
    ? `${line}. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.` : line
  const info = { status: 'rejected', resetsAt, rateLimitType: type, overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false }
  return {
    text, when, waits: which === 'five_hour',
    fields: {
      ...(which === 'old' ? {} : {
        apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: info, plan_limit_line: line },
        quotaLimits: { ...info, unifiedRateLimitFallbackAvailable: false },
      }),
      error: 'rate_limit', apiErrorStatus: 429, apiErrorType: 'rate_limit_error',
    },
  }
}

/** A reset as Codex says it, on the computer's clock: its time alone today, else with its day. */
function codexWhen(at, now) {
  const when = new Date(at * 1000)
  const time = `${when.getHours() % 12 || 12}:${String(when.getMinutes()).padStart(2, '0')} ${when.getHours() < 12 ? 'AM' : 'PM'}`
  if (when.toDateString() === new Date(now).toDateString()) return time
  const day = when.getDate(), nth = day > 10 && day < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[day % 10] ?? 'th'
  return `${MONTHS[when.getMonth()]} ${day}${nth}, ${when.getFullYear()} ${time}`
}

/** Codex's refused turn: its `error`, and the `rateLimits` its count of tokens says before it, null for `old`. A model's limit
 *  has the model's name beside the windows. */
export function codexLimit(asked, model, now = Date.now()) {
  const which = limitOf(asked), resetsAt = seconds(now) + AHEAD[which], own = which === 'model' ? model.toUpperCase() : null
  const message = own
    ? `You’ve hit your usage limit for ${own}. Switch to another model now, or try again at ${codexWhen(resetsAt, now)}.`
    : 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage '
      + `to purchase more credits or try again at ${codexWhen(resetsAt, now)}.`
  if (which === 'old') return { error: { message }, rateLimits: null }
  const window = (window_minutes, spent, otherwise) => ({ used_percent: spent ? 100 : 40, window_minutes, resets_at: spent ? resetsAt : seconds(now) + otherwise })
  return {
    error: { message, codex_error_info: 'usage_limit_exceeded' },
    rateLimits: {
      limit_id: own ? `codex_${model}` : 'codex', limit_name: own,
      primary: window(300, which === 'five_hour', AHEAD.five_hour), secondary: window(7 * 24 * 60, which !== 'five_hour', AHEAD.weekly),
      credits: null, individual_limit: null, spend_control_reached: null, plan_type: null, rate_limit_reached_type: null,
    },
  }
}
