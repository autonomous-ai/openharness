/**
 * What each agent is called: one name to say, made here once for Talk, Think and a decision alike, and found again in what
 * the person said, which reaches us through a transcriber that knows no names ("chip cable" for "chief-cable").
 *
 * A title is what a person or an agent once typed, or a terminal's ("user@host:~/work/shop-monitor-2026-09-21-10-47"). Said
 * aloud it has no path, host, date, id or shortcut, and no more than about four words.
 */
import type { ChiefAgent } from '../types.js'

/** [say]: in every answer and every list. [full]: the whole title, tidied, to know it by when they say more or other words of it. */
export interface Name { say: string; full: string }
export type NotFound = { ok: false; why: string }

const SPOKEN_WORDS = 4
const FULL_CHARS = 80

const FUNCTION = new Set('the a an of for to in on at by from with and or but is are was be that this these those my our your its it as into onto over up out why how what when so all any some new tới của cho và là các những một để từ với trong trên'.split(' '))
const VERBS = new Set(('add ask audit build bump change check clean create cut debug deploy design draft explain explore export find finish fix get handle implement import improve install investigate launch look make measure merge migrate move '
  + 'optimize plan polish port prepare publish read refactor release remove rename replace research review rewrite run send set ship show simplify speed split start stop study summarize support test translate try tune turn update upgrade use verify watch wire write '
  + 'sửa thêm viết tìm kiểm làm tạo xem đọc dọn chuyển đổi').split(' '))
/** Words that say what kind of thing it is, not which. */
const GENERIC = new Set('agent agents one ones harness session chat claude codex guy thing project team worker bot con thằng đứa cái'.split(' '))
/** What an engine or a shell calls a conversation nobody named. */
const UNNAMED = /^(?:claude(?: code)?|codex|opencode|open code|cursor(?: agent)?|gemini|copilot|amp|grok|hermes|terminal|shell|zsh|bash|sh|fish|node|python3?|vim|ssh|tmux|untitled|new (?:session|chat|agent|conversation|harness|thread)|session|agent|chat|harness)(?: \d+)?$/i
const PLAIN_FOLDERS = new Set(['src', 'app', 'main', 'repo', 'code', 'work', 'home', 'project', 'projects', 'harnesses', 'worktrees', 'workspace', 'tmp', 'desktop', 'documents', 'downloads'])

/** The last folder of a path that says something: the project of a worktree, not the worktree's own made-up name. */
function lastFolder(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part && part !== '~' && part !== '.' && part !== '..')
  const tree = parts.findIndex((part) => /^\.?worktrees?$/i.test(part))
  if (tree >= 0 && parts[tree + 1]) return parts[tree + 1]
  return parts.toReversed().find((part) => !PLAIN_FOLDERS.has(part.toLowerCase())) ?? ''
}

function tidy(title: string): string {
  let text = title.normalize('NFC').trim()
  // A shell's title is who and where it is; only the folder says what for.
  text = /^[\w.-]+@[\w.-]+(?:\s*:\s*|\s+)(\S.*)$/.exec(text)?.[1] ?? text
  if (/^(?:~|\/|[a-z]:\\|\.{1,2}\/)/i.test(text)) text = lastFolder(text)
  text = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b(?:feat|feature|fix|bugfix|hotfix|chore|refactor|docs|test|ci|build|perf|release|wip)\/(?=\S)/gi, '')
    // A path among other words is called by its file.
    .replace(/(?:^|(?<=\s))(?:~|\.{0,2})?(?:[\w.-]*\/)+([\w.-]+)/g, (_, file: string) => file.replace(/\.\w{1,5}$/, ''))
    // "( 13)", "[2]", "(⌘3)": a place in a list, a shortcut.
    .replace(/[([{][^\p{L})\]}]*[)\]}]/gu, ' ')
    .replace(/\b(?:19|20)\d\d[-_.]\d{1,2}(?:[-_.]\d{1,2}(?:[-_. T]\d{1,2}(?:[-_.:h]\d{2}){0,2})?)?(?![\p{L}\d])/gu, ' ')
    .replace(/\b(?:19|20)\d{6}(?:[-_T]?\d{4,6})?\b/g, ' ')
    .replace(/\b\d{1,2}[:h]\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\p{M}\s'’&+]+/gu, ' ')
  // An id or a pull request's number is no part of a name; "Mood 2", "T480" and "2026" are.
  const words = text.split(/\s+/).filter((word) => word && !/^(?=.*\d)[0-9a-f]{4,}$/i.test(word) || /^(?:19|20)\d\d$/.test(word)).filter((word) => !/^\d{3}$/.test(word))
  const name = words.join(' ').slice(0, FULL_CHARS).trim()
  return UNNAMED.test(name) ? '' : name
}

const full = (agent: ChiefAgent): string => tidy(agent.name) || tidy(lastFolder(agent.folder)) || `the ${agent.engine || 'unnamed'} one`

/** At most four words of it: what is done for a title that begins with doing something, else what it is, which comes last. */
export function shorten(name: string): string {
  // "Find out why the lamps restart at night" is about the lamps.
  const words = name.replace(/^(?:find out|figure out|investigate|look into|check|see|debug|explain|understand) (?:why|how|what|if|whether) (?:the |our |my )?/i, '').split(' ')
  if (words.length <= SPOKEN_WORDS) return words.join(' ')
  const says = (word: string): boolean => !FUNCTION.has(word.toLowerCase())
  const trimmed = (some: string[]): string[] => { const kept = [...some]; while (kept.length && !says(kept.at(-1)!)) kept.pop(); return kept }
  if (!VERBS.has(words[0].toLowerCase())) {
    const at = words.findIndex((word, index) => index > 0 && !says(word))
    const thing = at < 0 ? words : words.slice(0, at)
    if (thing.length >= 2) return thing.slice(-3).join(' ')
  }
  const first = trimmed(words.slice(0, SPOKEN_WORDS))
  return first.filter(says).length >= 3 ? first.join(' ') : words.filter(says).slice(0, SPOKEN_WORDS).join(' ')
}

/** A text by its letters alone: "atlas OS" is "atlasOS". */
export const letters = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '')
const computer = (agent: ChiefAgent): string => agent.machineName.replace(/\.local$/i, '').replace(/[-_]+/g, ' ').trim() || 'another computer'
const project = (agent: ChiefAgent): string => tidy(lastFolder(agent.folder))
const runs = (agent: ChiefAgent): boolean => agent.state !== 'stopped' && agent.state !== 'gone'
const ORDER = ['', 'the other ', 'the third ', 'the fourth ', 'the fifth ']

/** Those of one name, told apart as a person would: the computer, the project, the kind. Never an id. */
function apart(agents: ChiefAgent[], name: string): Map<string, string> {
  const ways: Array<(agent: ChiefAgent) => string> = [
    (agent) => ` on ${computer(agent)}`,
    (agent) => (project(agent) && letters(project(agent)) !== letters(name) ? ` in ${project(agent)}` : ''),
    (agent) => (project(agent) && letters(project(agent)) !== letters(name) ? ` in ${project(agent)} on ${computer(agent)}` : ` on ${computer(agent)}`),
    (agent) => `, the ${agent.engine} one`,
  ]
  const way = ways.find((of) => new Set(agents.map(of)).size === agents.length) ?? ways[0]
  const count = new Map<string, number>()
  return new Map(agents.toSorted((a, b) => (a.id < b.id ? -1 : 1)).map((agent) => {
    const said = `${name}${way(agent)}`, before = count.get(said) ?? 0
    count.set(said, before + 1)
    return [agent.id, `${ORDER[before] ?? `number ${before + 1} of `}${said}`]
  }))
}

/** Each agent's name, by id. The ones that run have the plain names; one that is closed is "the old" one of them. */
export function namesOf(agents: ChiefAgent[]): Map<string, Name> {
  const names = new Map<string, Name>()
  const taken = new Set<string>()
  const give = (agent: ChiefAgent, say: string): void => {
    let name = say
    for (let n = 1; taken.has(letters(name)); n++) name = `${ORDER[n] ?? `number ${n + 1} of `}${say}`
    taken.add(letters(name))
    names.set(agent.id, { say: name, full: full(agent) })
  }
  const groupsOf = (some: ChiefAgent[], by: (agent: ChiefAgent) => string): ChiefAgent[][] => {
    const groups = new Map<string, ChiefAgent[]>()
    for (const agent of some) {
      const key = letters(by(agent)), group = groups.get(key)
      if (group) group.push(agent); else groups.set(key, [agent])
    }
    return [...groups.values()]
  }
  for (const group of groupsOf(agents.filter(runs), (agent) => shorten(full(agent)))) {
    // Two long titles that end alike keep their length: "high" and "low frequency inference business model".
    for (const same of group.length === 1 ? [group] : groupsOf(group, full)) {
      const name = same.length === group.length ? shorten(full(same[0])) : full(same[0])
      const each = same.length === 1 ? undefined : apart(same, name)
      for (const agent of same) give(agent, each?.get(agent.id) ?? name)
    }
  }
  for (const agent of agents.filter((one) => !runs(one)).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const name = shorten(full(agent))
    give(agent, taken.has(letters(name)) ? `the old ${name}` : name)
  }
  return names
}

/** What each agent is called, by id. */
export const handles = (agents: ChiefAgent[]): Map<string, string> => new Map([...namesOf(agents)].map(([id, name]) => [id, name.say]))

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
const like = (a: string, b: string): number => (a && b ? 1 - distance(a, b) / Math.max(a.length, b.length) : 0)

/** How a word sounds, roughly: its consonants, with those a transcriber takes for each other made one. */
const sound = (word: string): string => letters(word).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
  .replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/ph/g, 'f').replace(/gh/g, '').replace(/tch|ch|sh|j|dge/g, 'x').replace(/ck|qu|q/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/[cg]/g, 'k').replace(/z/g, 's').replace(/v/g, 'f').replace(/d/g, 't').replace(/b/g, 'p')
  .replace(/(?!^)[wyh]/g, '').replace(/[aeiou]+/g, '').replace(/(.)\1+/g, '$1')
/** Two words a transcriber may take for each other. A short one has to sound the same from its first letter on. */
function sameWord(a: string, b: string): boolean {
  if (a === b || a === `${b}s` || b === `${a}s`) return true
  if (Math.min(a.length, b.length) < 4) return false
  return like(a, b) >= 0.8 || (sound(a) === sound(b) && sound(a).length >= 2 && Math.abs(a.length - b.length) <= 2)
}

const tokens = (text: string): string[] => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().split(' ').filter(Boolean)
const telling = (text: string): string[] => tokens(text).filter((word) => !FUNCTION.has(word) && !GENERIC.has(word))

/** How much [said] is this agent's name, 0 to 1. A word that many names share says little. */
function fits(said: string, name: Name, weigh: (word: string) => number): number {
  const whole = Math.max(...[name.say, name.full].map((one) => like(letters(said), letters(one))))
  const words = telling(said)
  if (!words.length) return whole
  const known = [...new Set([...telling(name.say), ...telling(name.full)])]
  let sum = 0, found = 0
  for (const word of words) {
    // One that is in no name may be another heard wrong.
    const weight = weigh(word) || UNKNOWN
    sum += weight
    if (known.some((one) => sameWord(word, one))) found += weight
  }
  return Math.max(whole, found / sum)
}
const weigher = (names: Map<string, Name>): ((word: string) => number) => {
  const all = [...names.values()].map((name) => [...new Set([...telling(name.say), ...telling(name.full)])])
  return (word) => { const many = all.filter((one) => one.some((other) => sameWord(word, other))).length; return many ? 1 / many : 0 }
}
const UNKNOWN = 0.4

/** Near enough to be the one, and clear of the next. */
const FITS = 0.7, CLEAR = 0.1

/** The agent [said] means: its name as it is listed, with or without what a list says after it, words of its title, or its id. */
export function findAgent(agents: ChiefAgent[], said: unknown): { ok: true; agent: ChiefAgent } | NotFound {
  const want = typeof said === 'string' ? said.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  const names = namesOf(agents)
  const some = [...agents.filter(runs), ...agents.filter((agent) => !runs(agent))]
  const listed = want.split(' · ')[0]
  const whole = letters(listed)
  const exact = whole ? some.find((agent) => letters(names.get(agent.id)!.say) === whole) ?? agents.find((agent) => agent.id.toLowerCase() === want.toLowerCase()) : undefined
  if (exact) return { ok: true, agent: exact }
  const none: NotFound = { ok: false, why: `No agent is called "${want.slice(0, 60)}". Use a name as it is listed.` }
  if (!whole) return none
  const among = (found: ChiefAgent[]): { ok: true; agent: ChiefAgent } | NotFound | undefined => found.length === 1 ? { ok: true, agent: found[0] }
    : found.length ? { ok: false, why: `${found.length} agents fit that name: say which, ${found.slice(0, 5).map((agent) => names.get(agent.id)!.say).join(' or ')}.` } : undefined
  const titled = some.filter((agent) => letters(agent.name) === whole || letters(names.get(agent.id)!.full) === whole)
  const running = titled.filter(runs)
  const byTitle = among(running.length ? running : titled) ?? (/^[0-9a-f-]{4,}$/i.test(want) ? among(agents.filter((agent) => agent.id.toLowerCase().startsWith(want.toLowerCase()))) : undefined)
  if (byTitle) return byTitle
  const weigh = weigher(names)
  const near = some.filter(runs).map((agent) => ({ agent, score: fits(listed, names.get(agent.id)!, weigh) })).filter((one) => one.score >= FITS).sort((a, b) => b.score - a.score)
  return among(near.filter((one) => near[0].score - one.score < CLEAR).map((one) => one.agent)) ?? none
}

/** Before a name that may have been heard as another word: "tell dogs to wait". */
const BEFORE_A_NAME = new Set('tell ask is has did does do about with for to from at and how is s let have get bảo nhắn cho với của về hỏi là'.split(' '))

export interface Mention { agent: ChiefAgent; /** The words it was heard as, in small letters. */ heard: string }

/** The agents that run and are named in [text], as a transcriber may have written them. The surest first. */
export function mentioned(agents: ChiefAgent[], text: string): Mention[] {
  const words = tokens(text)
  const alive = agents.filter(runs)
  const names = namesOf(agents)
  const weigh = weigher(names)
  const found: Array<Mention & { score: number }> = []
  for (const agent of alive) {
    const name = names.get(agent.id)!
    let best: { heard: string; score: number } | undefined
    const take = (heard: string, score: number): void => { if (!best || score > best.score || (score === best.score && heard.length > best.heard.length)) best = { heard, score } }
    for (const form of new Set([name.say, name.full])) {
      const joined = letters(form), size = tokens(form).length
      for (let from = 0; from < words.length; from++) for (let length = 1; length <= Math.min(size + 2, words.length - from); length++) {
        const window = words.slice(from, from + length), said = window.join('')
        if (said === joined) take(window.join(' '), 1)
        else if (joined.length >= 6 && Math.abs(said.length - joined.length) <= joined.length * 0.35) {
          const alike = Math.max(like(said, joined), sound(said) === sound(joined) && sound(joined).length >= 3 ? 0.9 : 0)
          if (alike >= 0.78) take(window.join(' '), alike)
        } else if (length === 1 && size === 1 && BEFORE_A_NAME.has(words[from - 1]) && sameWord(said, joined)) take(said, 0.8)
      }
      // Some of its words, when they are its own: "the inference business one".
      const own = telling(form)
      if (own.length < 2) continue
      const there = words.filter((word) => own.some((one) => sameWord(word, one)))
      const rare = there.filter((word) => weigh(word) === 1)
      if (there.length >= 2 && rare.length && there.length / Math.min(own.length, 3) >= 0.6) take(there.join(' '), 0.75)
      else if (rare.some((word) => word.length >= 4) && own.length === 2) take(rare[0], 0.74)
    }
    if (best) found.push({ agent, ...(best as { heard: string; score: number }) })
  }
  // A name inside another's ("Site" in "Site monitor") is not said when the longer one is.
  return found.sort((a, b) => b.score - a.score || b.heard.length - a.heard.length)
    .filter((one, index, all) => !all.slice(0, index).some((other) => other.heard !== one.heard && ` ${other.heard} `.includes(` ${one.heard} `)))
    .map(({ agent, heard }) => ({ agent, heard }))
}
