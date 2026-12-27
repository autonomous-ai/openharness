import type { Daemon } from '../agentClient/daemon.js'
import { validPullRequestUrl } from '../lib/sessionWorkWire.js'
import type { PlayerSession } from './playerLibrary.js'
import type { Focus } from './chiefFocus.js'

type Item = Record<string, unknown>
type Source = { local: string; open: (id: string) => Promise<Pick<Daemon, 'request' | 'close'>> }
export type TeamRead = { accounts: Item[]; rows: Item[]; partial: boolean }
const list = (v: unknown, cap: number): Item[] =>
  Array.isArray(v) ? v.slice(0, cap).filter((x) => x && typeof x === 'object') : []
const obj = (v: unknown): Item => (v && typeof v === 'object' ? (v as Item) : {})
const stamp = (v: unknown) => (typeof v === 'string' && v.length < 50 ? Date.parse(v) : NaN)
const HOUR = 3600000
const link = (v: unknown): v is string => typeof v === 'string' && v.length <= 350 && validPullRequestUrl(v)
const limit = 12

// Reuse the same owner-scoped, read-only tool requests as Harness accounts and show --work.
// Never let a PR URL in a chat message select a repository or a machine.
export async function readTeam(agents: PlayerSession[], signal: AbortSignal, source?: Source): Promise<TeamRead> {
  if (!source) {
    const { openDaemon, whereFor } = await import('../agentClient/daemon.js')
    const local = whereFor(undefined)
    source = { local: local.machineId, open: (id) => openDaemon(local, id) }
  }
  const host = source
  const roster = agents.slice(0, 1000).filter((a) => a.status !== 'offline')
  const computers = [...new Set([host.local, ...roster.map((a) => a.machineId).filter(Boolean)])]
  const hosts = computers.slice(0, limit)
  const checkHosts = Math.min(3, hosts.length)
  const out: TeamRead = { accounts: [], rows: [], partial: checkHosts < computers.length || agents.length > 1000 }
  const allowance = Math.floor(limit / checkHosts)
  async function readHost(id: string, index: number) {
    if (signal.aborted) return
    const ids = new Set(roster.filter((a) => (a.machineId || host.local) === id).map((a) => a.id))
    const client = await host.open(id).catch(() => undefined)
    if (!client) {
      out.partial = true
      return
    }
    const stop = () => client.close()
    if (signal.aborted) {
      stop()
      return
    }
    signal.addEventListener('abort', stop, { once: true })
    async function get(type: string, payload: Item = {}): Promise<Item> {
      if (signal.aborted) return {}
      try {
        const result = await client!.request(type, payload, 6500)
        if (!result.error) return result
      } catch {
        /* A partial read must not turn into an all-clear. */
      }
      out.partial = true
      return {} as Item
    }
    async function accounts() {
      const reply = await get('accounts_list', { labels: true })
      if (reply.labels === true) out.accounts[index] = reply
      else out.partial = true
    }
    async function checks() {
      if (!ids.size) return
      const response = await get('agents_list')
      if (!Array.isArray(response.agents)) {
        out.partial = true
        return
      }
      const active = list(response.agents, 1000)
        .filter((a) => typeof a.id === 'string' && ids.has(a.id))
        .sort((a, b) => (stamp(b.updatedAt) || 0) - (stamp(a.updatedAt) || 0))
      const urls = new Set<string>()
      const candidates: Item[] = []
      for (const a of active.slice(0, 100)) {
        const ctx = obj(a.gitContext)
        const recent = [...list(ctx.pullRequests, 6), ...list(obj(ctx.history).pullRequests, 6)]
        let current = false
        for (const p of recent) {
          if (!link(p.url)) continue
          const seen = obj(p.result)
          if (
            !['Open', 'Draft'].includes(String(seen.state)) &&
            !(stamp(p.at) > Date.now() - 24 * HOUR || stamp(seen.mergedAt) > Date.now() - 24 * HOUR)
          )
            continue
          urls.add(p.url)
          current = true
        }
        const project = obj(a.project)
        if (
          !current &&
          project.remote &&
          typeof project.branch === 'string' &&
          project.branch &&
          !/^(master|main)$/.test(project.branch) &&
          stamp(a.updatedAt) > Date.now() - 24 * HOUR
        )
          candidates.push(a)
      }
      // The saved links can trail a new branch. Ask its owning machine for the newest two.
      const fresh = candidates.slice(0, 2)
      if (candidates.length > 2 || active.length > 100) out.partial = true
      await Promise.all(
        fresh.map(async (a) => {
          const found = await get('git_pull_request', { agentId: a.id })
          if (found.status === 'found' && link(found.url)) urls.add(found.url)
          else if (found.status !== 'none') out.partial = true
        }),
      )
      if (!urls.size) return
      const wanted = [...urls].slice(0, allowance)
      if (wanted.length < urls.size) out.partial = true
      const result = await get('git_pull_requests_status', { urls: wanted })
      for (const url of wanted) {
        const row = list(result.rows, limit).find((p) => p.url === url)
        if (row?.status === 'found') out.rows.push(row)
        else out.partial = true
      }
    }
    try {
      await Promise.all([accounts(), index < checkHosts ? checks() : undefined])
    } finally {
      signal.removeEventListener('abort', stop)
      if (!signal.aborted) stop()
    }
  }
  // Account availability covers the roster, while PR checks keep their original budget.
  let cursor = 0
  await Promise.all(Array.from({ length: checkHosts }, async () => {
    while (cursor < hosts.length && !signal.aborted) {
      const index = cursor++
      await readHost(hosts[index], index)
    }
  }))
  signal.throwIfAborted()
  out.accounts = out.accounts.filter(Boolean)
  return out
}

type Window = { left: number; reset: number; workers: number; span: 'Weekly' | '5-hour' }
function allowanceFor(data: TeamRead, provider: string, at: number) {
  const windows: Window[] = []
  const left: number[] = []
  let total = 0
  // Count configured accounts per computer. Even unrelated logins can share a label.
  const rank = (a: Window, b: Window) => a.left - b.left || b.reset - a.reset
  for (const answer of data.accounts) {
    if (answer.labels !== true) continue
    const engine = list(answer.engines, 4).find((x) => x.engine === provider)
    for (const a of list(engine?.accounts, 32)) {
      if (a.paused || !(a.state === 'ready' || a.state === 'limited')) continue
      total++
      left.push(-1)
      const candidates: Window[] = []
      const workers =
        (Array.isArray(a.agents) ? a.agents.length : 0) +
        (Number.isSafeInteger(a.moreAgents) ? Number(a.moreAgents) : 0)
      const blocked = obj(a.limited)
      const future = (v: unknown): v is number =>
        typeof v === 'number' && Number.isSafeInteger(v) && v > at && v < at + 10 * 24 * HOUR
      if (a.state === 'limited' && future(blocked.until) && (blocked.by === 'week' || blocked.by === '5h')) {
        windows.push({ left: 0, span: blocked.by === 'week' ? 'Weekly' : '5-hour', reset: blocked.until, workers })
        left[total - 1] = 0
        continue
      }
      if (
        typeof a.readAt !== 'number' ||
        !Number.isFinite(a.readAt) ||
        a.readAt > at + 60000 ||
        at - a.readAt > HOUR ||
        a.state === 'limited'
      )
        continue
      for (const key of ['week', 'fiveHour']) {
        const w = obj(a[key])
        if (!future(w.resetsAt) || typeof w.usedPercent !== 'number' || !(w.usedPercent >= 0 && w.usedPercent <= 100))
          continue
        candidates.push({
          left: w.usedPercent === 100 ? 0 : Math.max(1, Math.floor(100 - w.usedPercent)),
          span: key === 'week' ? 'Weekly' : '5-hour',
          reset: w.resetsAt,
          workers,
        })
      }
      if (candidates.length) {
        const tightest = candidates.sort(rank)[0]
        windows.push(tightest)
        left[total - 1] = tightest.left
      }
    }
  }
  // Preserve the most constrained active account for alerts. Today describes the whole pool.
  const active = windows.sort((a, b) => Number(!a.workers) - Number(!b.workers) || rank(a, b))[0] as Window | undefined
  const ready = windows.filter((w) => w.left > 0).length
  const limited = windows.length - ready
  const low = windows.filter((w) => w.left > 0 && w.left <= 10).length
  const resets = windows.filter((w) => (limited ? !w.left : w.left <= 10)).map((w) => w.reset)
  const reset = resets.length ? localTime(Math.min(...resets)) : ''
  const pool = total ? { total, ready, low, limited, reset, left } : undefined
  return { active, pool, expires: Math.min(...windows.map((w) => w.reset)) }
}
function localTime(t: number) {
  const date = new Date(t)
  return (
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()] +
    ' ' +
    String(date.getHours()).padStart(2, '0') +
    ':' +
    String(date.getMinutes()).padStart(2, '0')
  )
}

export function liveQuestion(words: string) {
  const text = words.trim().replace(/[?.!]+$/, '')
  if (!/^(how|what|when|did|are|is|do we|any|which|show me|check|give me|where|have we)\b/i.test(text)) return
  if (/\b(ask|send|tell|assign|reply|fix|cancel|review after|deploy it)\b/i.test(text)) return
  if (/\b(claude|codex|allowances?|limits?|quotas?|capacity|usage left)\b/i.test(text)) return 'quota' as const
  if (/\b(ci|checks?|pull requests?|prs?|merged|ship|shipped|merges|github|c i)\b/i.test(text)) return 'ci' as const
}

export function reportFor(read: TeamRead, at = Date.now()) {
  const flags: Focus[] = []
  const claudeAccounts = allowanceFor(read, 'claude', at)
  const codexAccounts = allowanceFor(read, 'codex', at)
  const claude = claudeAccounts.active
  const codex = codexAccounts.active
  const windowText = (v: Window | undefined) =>
    v ? v.span + (v.workers ? ' · ' + v.workers + (v.workers === 1 ? ' agent' : ' agents') : '') : 'No recent reading'
  const reset = (v: Window | undefined) => (v ? localTime(v.reset) : '')
  const quotas: [string, Window | undefined][] = [
    ['Claude', claude],
    ['Codex', codex],
  ]
  const answers = quotas.map(([name, slot]) => {
    if (!slot) return name + ' has no recent reading.'
    const pool = name === 'Claude' ? claudeAccounts.pool : codexAccounts.pool
    const summary = pool && pool.total > 1
      ? pool.ready + ' of ' + pool.total + ' ' + name + ' accounts have capacity.' +
        (pool.limited ? ' ' + pool.limited + ' at limit.' : '') +
        (pool.total > pool.ready + pool.limited ? ' Some readings are unavailable.' : '') + ' '
      : ''
    const subject = summary ? (slot.workers ? 'One active account' : 'One account') : name
    const description = summary + subject + ' has ' + slot.left + '% left on its ' + slot.span.toLowerCase() + ' limit. Resets ' + reset(slot) + '.'
    if (slot.left <= 10 && slot.workers > 0) {
      const other = name === 'Claude' ? codex : claude
      const spare = pool && pool.ready > pool.low
      const next = spare
        ? ' Another ' + name + ' account has capacity.'
        : other && other.left > 10
          ? ' ' + (name === 'Claude' ? 'Codex' : 'Claude') + ' has ' + other.left + '% left.'
          : ''
      flags.push({
        key: 'allowance-' + name + slot.span + slot.reset + (slot.left ? 'near' : 'out'),
        kind: 'limit',
        agent: '',
        name: name + (summary ? ' account' : '') + ' ' + slot.span.toLowerCase(),
        line: slot.left + '% left. Resets ' + reset(slot) + '.' + next,
        source: 'live',
      })
    }
    return description
  })
  const quota = answers.join(' ')
  const unique = new Map<string, Item>()
  for (const r of read.rows)
    if (link(r.url) && r.status === 'found' && ['Open', 'Draft', 'Merged', 'Closed'].includes(String(r.state)))
      unique.set(r.url.toLowerCase(), r)
  const rows = [...unique.values()]
  const open = rows.filter((r) => r.state === 'Open' || r.state === 'Draft')
  const today = new Date(at).setHours(0, 0, 0, 0)
  const merged = rows.filter(
    (r) => r.state === 'Merged' && stamp(r.mergedAt) >= today && stamp(r.mergedAt) <= at,
  ).length
  const failing = open.filter((r) => r.ci === 'failing').length
  const pending = open.filter((r) => r.ci === 'pending').length
  const missing = open.filter((r) => !['passing', 'pending', 'failing'].includes(String(r.ci))).length
  const passing = open.length - pending - failing - missing
  const partial = read.partial || missing > 0
  const coverage = rows.length
    ? rows.length + ' PR' + (rows.length === 1 ? '' : 's') + ' checked · today’s merges' + (partial ? ' · partial' : '')
    : read.partial
      ? 'Partial report · no verified PRs'
      : 'No linked PRs verified'
  const ci = !rows.length
    ? 'I couldn’t verify any linked pull requests.'
    : 'Of ' +
      rows.length +
      ' checked, ' +
      merged +
      ' merged today. ' +
      failing +
      ' failing, ' +
      pending +
      ' pending, ' +
      passing +
      ' passing.' +
      (missing ? ' ' + missing + ' with no check results.' : '') +
      (partial ? ' Partial coverage.' : '')
  if (failing)
    flags.push({
      key: 'ci-live-' + failing,
      kind: 'ci',
      source: 'live',
      agent: '',
      name: 'GitHub checks',
      line:
        failing +
        ' of ' +
        open.length +
        ' open PRs failing.' +
        (pending ? ' ' + pending + ' pending.' : '') +
        ' Check the first failure.',
    })
  const frame = {
    t: 'chief.live',
    claudePool: claudeAccounts.pool,
    codexPool: codexAccounts.pool,
    claude: windowText(claude),
    codex: windowText(codex),
    claudeReset: reset(claude),
    codexReset: reset(codex),
    claudeLeft: claude?.left,
    codexLeft: codex?.left,
    coverage,
    ...(rows.length ? { merged, failing, pending } : {}),
  }
  return {
    frame,
    flags,
    ci,
    quota,
    claude: answers[0],
    codex: answers[1],
    partial,
    expires: Math.min(
      at + 300000,
      claudeAccounts.expires,
      codexAccounts.expires,
      new Date(at).setHours(24, 0, 0, 0),
    ),
  }
}
export type TeamReport = ReturnType<typeof reportFor>
