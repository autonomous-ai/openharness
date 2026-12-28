import { errorKind } from '../lib/log.js'
import { readPrivateStateFile, atomicWriteJsonAsync } from '../lib/secureState.js'
import type { TurnStatsFields } from './turnStats.js'
import type { Focus } from './chiefFocus.js'
import { ChiefReminders } from './chiefReminders.js'
import { ChiefAttention } from './chiefAttention.js'
import { ReportTimes } from './chiefProjects.js'
import { ChiefKeys } from './chiefKeys.js'

const dateKey = () => {
  const d = new Date()
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-')
}
const counts = () => ({ date: dateKey(), turns: 0, commits: 0, passed: 0, failures: 0, tokens: 0, samples: 0 })
const preferences = () => ({ priority: '', style: '', tokenLimit: 0 })
const amount = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? Math.min(n, 2_000_000_000) : 0
const MAX = 2_000_000_000
export const shortCount = (value: number) =>
  value >= 1000000 ? (value / 1000000).toFixed(1) + 'M' : value >= 1000 ? Math.floor(value / 1000) + 'k' : String(value)
type Policy = ReturnType<typeof preferences>

// A local day is a window over the device service's observations. Neither token counts
// nor successful git commits imply a particular cost, review, merge or deployment.
export class ChiefDesk {
  readonly keys: ChiefKeys
  readonly reports = new ReportTimes()
  readonly reminders = new ChiefReminders(() => this.changed())
  private day = counts()
  private choices = preferences()
  private attention = new ChiefAttention()
  private writing = Promise.resolve()
  private flush?: ReturnType<typeof setTimeout>
  private readonly seen = new Set<string>()
  private readonly measured = new Set<string>()
  private readonly streak = new Map<string, { count: number; tokens: number; since: number }>()
  private readonly failedRuns = new Map<string, number>()
  private error = false
  private readOnly = false
  private serial = ''
  private pauseUntil = 0
  private night = false
  private volume = 100
  get speechGain() { return this.volume / 100 }
  private lastLater = 0
  private handoff = ''
  constructor(
    private readonly file: string | undefined,
    private readonly log: (line: string) => void,
    showKeys: (ids: string[]) => void,
  ) {
    this.keys = new ChiefKeys(() => this.changed(), showKeys)
    if (!file) return
    try {
      const record = JSON.parse(readPrivateStateFile(file, 48 * 1024))
      // A bad style or priority must never turn the speaker back up or wake
      // the room. The rest of an unreadable record stays untouched on disk.
      this.night = record.asleep === true
      if (Number.isInteger(record.volume) && record.volume >= 1 && record.volume <= 100) this.volume = record.volume
      if (
        record.version !== 1 ||
        typeof record.priority !== 'string' ||
        typeof record.style !== 'string' ||
        record.priority.length > 110 ||
        record.style.length > 80
      )
        throw Error('invalid')
      this.attention = new ChiefAttention(record.attention)
      this.keys.restore(record.keys)
      this.reports.restore(record.reports)
      this.reminders.restore(record.reminders)
      this.choices = { priority: record.priority, style: record.style, tokenLimit: amount(record.tokenLimit) }
      if (record.today?.date === this.day.date) {
        for (const k of ['turns', 'commits', 'passed', 'tokens', 'failures', 'samples'] as const)
          this.day[k] = amount(record.today[k])
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.error = this.readOnly = true
        this.log('chief preferences unreadable')
      }
    }
  }
  private rollover() {
    if (this.day.date === dateKey()) return
    this.day = counts()
    this.seen.clear()
    this.measured.clear()
    this.failedRuns.clear()
    this.streak.clear()
  }
  get today() {
    this.rollover()
    return this.day
  }
  get preferences() {
    return this.choices
  }
  get quiet() {
    return this.night || Date.now() < this.pauseUntil
  }
  get asleep() {
    return this.night
  }
  // Only a direct bedtime request can end Talk. “Reply, I’m going to bed”
  // belongs to the person waiting for an answer.
  bedtimeVolume(command: string) {
    const text = command.replace(/^chief[, ]+/i, '')
    const sleep = /(?:^|[.,! ]+)(?:good ?night|i(?:['’]m| am) (?:going to (?:sleep|bed)|sleeping)(?: now)?)(?:[, ]+chief)?$/i.exec(text)
    if (!sleep) return
    if (!sleep.index) return this.volume
    const level = this.volumeLevel(text.slice(0, sleep.index))
    if (level !== undefined) return level >= 1 && level <= 100 ? level : this.volume
  }
  async setAsleep(value: boolean, volume = this.volume) {
    if (value === this.night && volume === this.volume) return
    this.night = value
    this.volume = volume
    await this.save()
    if (this.error) this.log('chief night state not saved')
  }
  get minutes() {
    return Math.max(0, Math.ceil((this.pauseUntil - Date.now()) / 60000))
  }
  pause(minutes: number) {
    this.pauseUntil = minutes > 0 ? Date.now() + minutes * 60000 : 0
  }
  later() {
    const now = Date.now()
    if (this.lastLater && now - this.lastLater < 120000 && !this.quiet) {
      this.pause(15)
      this.lastLater = 0
      return true
    }
    this.lastLater = now
    return false
  }
  review(message: string) {
    this.handoff = message
  }
  audible(item: Focus) {
    return !this.attention.quiet(item.kind)
  }
  feedback(item: Focus, action: 'later' | 'engage') {
    // The left button on a result means Done. It says nothing about future interruptions.
    if (item.kind === 'result' && action === 'later') return
    const before = this.attention.snapshot()[item.kind]
    this.attention.record(item.kind, action)
    if (this.attention.snapshot()[item.kind] !== before) this.changed()
  }
  private save() {
    clearTimeout(this.flush)
    this.flush = undefined
    const file = this.file
    if (!file || this.readOnly) return Promise.resolve()
    const record = {
      version: 1,
      ...this.choices,
      attention: this.attention.snapshot(),
      keys: this.keys.snapshot(),
      reports: this.reports.snapshot(),
      reminders: this.reminders.snapshot(),
      ...(this.night ? { asleep: true } : {}),
      ...(this.volume < 100 ? { volume: this.volume } : {}),
      today: { ...this.today },
    }
    this.writing = this.writing.then(async () => {
      try {
        this.error = !(await atomicWriteJsonAsync(file, record, 'trust'))
      } catch (error) {
        this.error = true
        this.log('chief local save failed' + ' · ' + errorKind(error))
      }
    })
    return this.writing
  }
  private changed() {
    if (this.flush || !this.file) return
    this.flush = setTimeout(() => void this.save(), 15000)
    this.flush.unref?.()
  }
  close() {
    this.keys.close()
    if (this.flush) void this.save()
  }
  private async remember(choices: Policy) {
    const before = this.choices
    this.choices = choices
    await this.save()
    if (this.error) {
      this.choices = before
      return 'I couldn’t save that preference on this Mac.'
    }
    return ''
  }
  // Spoken preferences are separate from the timing learned from Later.
  private volumeLevel(words: string) {
    const text = words.replace(/^(?:(?:can|could) you )?(?:please )?/i, '')
    const amount = /^(?:set )?(?:your |the )?volume (?:to )?([0-9]{1,3})(?: ?%| percent)?$/i.exec(text)
    if (amount) return Number(amount[1])
    if (/^(?:turn (?:it|the volume) down|speak (?:more quietly|softer)|quieter|(?:turn down|lower|reduce) (?:your|the) volume(?: of (?:the )?harness pro(?: device)?)?)$/i.test(text))
      return Math.max(1, Math.floor(this.volume / 2))
  }
  async command(words: string): Promise<string | undefined> {
    const text = words.replace(/[.?!]+$/, '').trim()
    const level = this.volumeLevel(text)
    if (level !== undefined) {
      if (level < 1 || level > 100) return 'Pick 1 to 100 percent.'
      this.volume = level
      await this.save()
      if (this.error) return 'Volume changed. I couldn’t save it.'
      return 'Volume at ' + level + ' percent.'
    }
    if (
      /^(?:please )?forget (?:my |all )?(?:preferences|priorities|memory|everything you remember|everything)$/i.test(
        text,
      )
    ) {
      const before = this.attention.snapshot()
      const keys = this.keys.snapshot()
      const reports = this.reports.snapshot()
      const reminders = this.reminders.snapshot()
      this.reminders.restore()
      this.reports.restore()
      this.attention.clear()
      this.keys.restore()
      const error = await this.remember(preferences())
      if (error) {
        this.attention = new ChiefAttention(before)
        this.keys.restore(keys)
        this.reports.restore(reports)
        this.reminders.restore(reminders)
      } else this.keys.show()
      return error || 'I cleared your preferences.'
    }
    if (
      /^(?:what (?:do you remember|are my priorities|is my priority)|what's my priority)(?: about me)?$/i.test(text)
    ) {
      return (
        [
          this.choices.priority,
          this.choices.style,
          this.choices.tokenLimit ? this.choices.tokenLimit + ' tokens per day' : '',
        ]
          .filter(Boolean)
          .join('. ') || 'I have no saved preferences.'
      )
    }
    const style = text.match(/^(?:remember (?:that )?)?I (?:like|prefer|want) (.{2,80})$/i)
    const priority = text.match(
      /^(?:remember (?:that )?(?:my (?:top )?priority is |(?:to )?prioritize )?|my (?:top )?priority is |(?:set (?:my )?priority to ))(.{2,110})$/i,
    )
    if (priority || (style && /^remember /i.test(text))) {
      const value = (style ?? priority)![1]
      if (/\[(?:secret|private|redacted|masked)|\b(?:token|password|private key|credential|api key)\b/i.test(value))
        return 'Keep credentials out of my memory.'
      if (style) return (await this.remember({ ...this.choices, style: value })) || 'I’ll remember that preference.'
      return (await this.remember({ ...this.choices, priority: value })) || 'Your priority is ' + value + '.'
    }
    const budget = text.match(
      /^(?:warn me (?:at|after)|(?:set )?(?:my )?(?:daily )?token (?:budget|limit) (?:is|to)) ([0-9][\d,]*)(?:\s*(thousand|million|k|m))?(?: tokens)?(?: today| per day| a day)?$/i,
    )
    if (budget) {
      const n = Number(budget[1].replaceAll(',', '')) * (!budget[2] ? 1 : /^m/i.test(budget[2]) ? 1e6 : 1e3)
      if (n < 1000 || n > MAX) return 'Choose a daily warning between 1,000 and two billion tokens.'
      return (
        (await this.remember({ ...this.choices, tokenLimit: n })) ||
        'I’ll flag it as you approach ' + n.toLocaleString('en-US') + ' observed tokens a day.'
      )
    }
    if (
      /^(?:how are we doing today|what changed today|today’s numbers|today's numbers|give me the numbers|how many (?:commits|tests|tokens)(?: today)?)$/i.test(
        text,
      )
    ) {
      const d = this.today
      if (!d.turns && !d.samples) return 'I haven’t observed a completed turn today.'
      return (
        'Today I saw ' +
        d.turns +
        ' turns and ' +
        d.commits +
        ' commits. ' +
        d.passed +
        ' tests passed, ' +
        d.failures +
        ' failed.' +
        (d.tokens ? ' ' + shortCount(d.tokens) + ' tokens reported.' : '')
      )
    }
    return undefined
  }
  report(id: string, headline: string) {
    if (!headline) return
    this.reports.record(id, headline)
    this.changed()
  }
  started(id: string) {
    this.seen.delete(id)
    this.measured.delete(id)
  }
  done(id: string, stats: TurnStatsFields | undefined) {
    const day = this.today
    if (!this.seen.has(id)) {
      if (this.seen.size >= 512) this.seen.delete(this.seen.values().next().value!)
      this.seen.add(id)
      day.turns = Math.min(MAX, day.turns + 1)
      this.changed()
    }
    if (!stats || this.measured.has(id)) return
    if (this.measured.size >= 512) this.measured.delete(this.measured.values().next().value!)
    this.measured.add(id)
    const tokens = amount(stats.tokensIn) + amount(stats.tokensOut)
    day.commits = Math.min(MAX, day.commits + amount(stats.commits))
    day.tokens = Math.min(MAX, day.tokens + tokens)
    day.passed = Math.min(MAX, day.passed + amount(stats.testsPassed))
    day.failures = Math.min(MAX, day.failures + amount(stats.testsFailed))
    day.samples++
    if (stats.testsFailed) this.failedRuns.set(id, (this.failedRuns.get(id) ?? 0) + 1)
    else if (stats.testsPassed) this.failedRuns.delete(id)
    if (this.failedRuns.size > 100) this.failedRuns.delete(this.failedRuns.keys().next().value!)
    if (stats.commits) this.streak.delete(id)
    else if (tokens > 0) {
      const last = this.streak.get(id)
      const chain = last && Date.now() - last.since < 3600000 ? last : { count: 0, tokens: 0, since: Date.now() }
      chain.count++
      chain.tokens += tokens
      this.streak.set(id, chain)
      if (this.streak.size > 100) this.streak.delete(this.streak.keys().next().value!)
    }
    this.changed()
  }
  repeats(id: string) {
    return this.failedRuns.get(id) ?? 0
  }
  flags(name: (id: string) => string): Focus[] {
    const out: Focus[] = []
    const used = this.today.tokens,
      cap = this.choices.tokenLimit
    if (cap && used >= 0.8 * cap) {
      const pct = Math.floor((used * 100) / cap)
      out.push({
        key: 'budget' + cap + this.day.date + (pct >= 100 ? 'over' : 'near'),
        kind: 'budget',
        name: 'Token use',
        agent: '',
        line: pct + '% of your daily target reported. ' + shortCount(used) + ' of ' + shortCount(cap) + ' tokens.',
      })
    }
    for (const [id, s] of this.streak) {
      if (s.count < 3 || s.tokens < 100000 || Date.now() - s.since > 3600000) continue
      out.push({
        key: 'pace' + id + s.since,
        kind: 'pace',
        agent: id,
        name: name(id) || 'Agent',
        line:
          shortCount(s.tokens) +
          ' reported tokens in ' +
          s.count +
          ' turns with no observed commit. Check progress before adding work.',
      })
      if (out.length >= 4) break
    }
    return out
  }
  frame(force = false, armed = false) {
    const d = this.today
    const state = {
      t: 'chief.today',
      turns: d.turns,
      commits: d.commits,
      passed: d.passed,
      failures: d.failures,
      tokens: d.tokens,
      minutes: this.minutes,
      armed,
      goal: this.error ? 'Check local storage' : this.choices.priority,
      review: this.handoff,
    }
    const key = JSON.stringify(state)
    if (!force && this.serial === key) return
    this.serial = key
    return state
  }
}
