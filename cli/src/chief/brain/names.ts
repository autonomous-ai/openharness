/**
 * What each agent is called: one name to say, made here once for Talk, Think and a decision alike, and found again in what
 * the person said, which reaches us through a transcriber that knows no names ("chip cable" for "chief-cable").
 *
 * A title is what a person or an agent once typed, or a terminal's ("user@host:~/work/shop-planner-2026-08-14-09-32"). Said
 * aloud it has no path, host, date, id or shortcut, and no more than about four words.
 */
import type { ChiefAgent } from '../types.js'
import { BEFORE_A_THING, isEveryday } from './words.js'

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
const UNNAMED = /^(?:claude(?: code)?|codex|opencode|open code|cursor(?: agent)?|gemini|copilot|amp|grok|hermes|terminal|shell|zsh|bash|sh|fish|cmd|pwsh|(?:administrator )?(?:windows )?powershell|node|python3?|vim|ssh|tmux|untitled|new (?:session|chat|agent|conversation|harness|thread)|session|agent|chat|harness)(?: \d+)?$/i
const PLAIN_FOLDERS = new Set(['src', 'app', 'main', 'repo', 'code', 'work', 'home', 'project', 'projects', 'harnesses', 'worktrees', 'workspace', 'tmp', 'desktop', 'documents', 'downloads'])

/** The last folder of a path that says something: the project of a worktree, not the worktree's own made-up name. */
function lastFolder(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part && !/^(?:~|\.{1,2}|[a-z]:)$/i.test(part))
  const tree = parts.findIndex((part) => /^\.?worktrees?$/i.test(part))
  if (tree >= 0 && parts[tree + 1]) return parts[tree + 1]
  return parts.toReversed().find((part) => !PLAIN_FOLDERS.has(part.toLowerCase())) ?? ''
}

export const tidy = kept((title: string): string => {
  let text = title.normalize('NFC').trim()
  if (BEGUN.test(text)) return ''
  // A shell's title is who and where it is; only the folder says what for.
  text = /^[\w.-]+@[\w.-]+(?:\s*:\s*|\s+)(\S.*)$/.exec(text)?.[1] ?? text
  if (/^(?:~|\/|[a-z]:[\\/]|\.{1,2}[\\/])/i.test(text)) text = lastFolder(text).replace(/\.exe$/i, '')
  text = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b(?:feat|feature|fix|bugfix|hotfix|chore|refactor|docs|test|ci|build|perf|release|wip)\/(?=\S)/gi, '')
    // A path among other words is called by its file.
    .replace(/(?:^|(?<=\s))(?:~|\.{0,2}|[a-z]:)?(?:[\w.-]*[\\/])+([\w.-]+)/gi, (_, file: string) => file.replace(/\.\w{1,5}$/, ''))
    // "( 13)", "[2]", "(⌘3)": a place in a list, a shortcut.
    .replace(/[([{][^\p{L})\]}]*[)\]}]/gu, ' ')
    .replace(/\b(?:19|20)\d\d[-_.]\d{1,2}(?:[-_.]\d{1,2}(?:[-_. T]\d{1,2}(?:[-_.:h]\d{2}){0,2})?)?(?![\p{L}\d])/gu, ' ')
    .replace(/\b(?:19|20)\d{6}(?:[-_T]?\d{4,6})?\b/g, ' ')
    .replace(/\b\d{1,2}[:h]\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\p{M}\s'’&+]+/gu, ' ')
  // An id or a pull request's number is no part of a name; "Grid 2", "T480" and "2026" are.
  const words = text.split(/\s+/).filter((word) => word && !/^(?=.*\d)[0-9a-f]{4,}$/i.test(word) || /^(?:19|20)\d\d$/.test(word)).filter((word) => !/^\d{3}$/.test(word))
  const name = words.join(' ').slice(0, FULL_CHARS).trim()
  return UNNAMED.test(name) ? '' : name
})

const full = (agent: ChiefAgent): string => tidy(agent.name) || tidy(lastFolder(agent.folder)) || `the ${agent.engine || 'unnamed'} one`

/** At most four words of it: what is done for a title that begins with doing something, else what it is, which comes last. */
export const shorten = kept((name: string): string => {
  // "Find out why the pumps restart at night" is about the pumps.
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
})

/** A text by its letters alone: "atlas OS" is "atlasOS". */
export const letters = kept((text) => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ''))
/** What Windows calls a computer by itself, DESKTOP-0TFH0OJ, nobody can say. */
const WINDOWS_OWN = /^(?:(DESKTOP|LAPTOP)-[A-Z\d]{7,8}|WIN-[A-Z\d]{11})$/
function computer({ machineName }: ChiefAgent): string {
  const own = WINDOWS_OWN.exec(machineName)
  return own ? `the ${own[1]?.toLowerCase() ?? 'Windows computer'}` : machineName.replace(/\.local$/i, '').replace(/[-_]+/g, ' ').trim() || 'another computer'
}
/** The computer of [agent] as said after "On your": the part of its name before a dot, where no other of [agents]' has that part,
 *  and a dot read as a space where one has ("MacBook.m2m" beside "MacBook.intel"). */
export function yourComputer(agent: ChiefAgent, agents: readonly ChiefAgent[]): string {
  const said = computer(agent).replace(/^the /, ''), [before] = said.split('.')
  const isOwn = !agents.some((other) => other.machineName !== agent.machineName && computer(other).replace(/^the /, '').split('.')[0] === before)
  return isOwn && before ? before : said.replace(/\./g, ' ')
}
/** "This Mac", in an agent's words, is the one it runs on, and they may sit at another. */
const THIS_ONE = /(?<![\p{L}\p{M}\p{N}])(?:(?:this|the local) (?:mac(?:book)?(?: (?:mini|studio|pro|air))?|computer|laptop|pc|machine(?! learning))|(?:cái |con )?(?:máy(?: tính)?|mac|laptop) này)(?![\p{L}\p{M}\p{N}])/giu
export const atItsComputer = (text: string, agent: ChiefAgent): string => text.replace(THIS_ONE, (said) => {
  const name = computer(agent)
  return /^\p{Lu}/u.test(said) ? name.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) : name
})
const project = (agent: ChiefAgent): string => tidy(lastFolder(agent.folder))
const runs = (agent: ChiefAgent): boolean => agent.state !== 'stopped' && agent.state !== 'gone'
const ORDER = ['', 'the other ', 'the third ', 'the fourth ', 'the fifth ']
/** "The other Claude Code one", and not "the other the Claude Code one". */
const nth = (before: number, said: string): string => `${ORDER[before] ?? `number ${before + 1} of `}${before ? said.replace(/^the /, '') : said}`
/** What Harness calls one until it has a title: "Claude Code harness 12-29 21:40". */
const BEGUN = /^.+ harness \d{1,2}-\d{1,2} (\d{1,2}:\d{2})(?::\d{2})?$/

/** Those of one name, told apart as a person would: the computer, the project, the kind. Never an id. */
function apart(agents: ChiefAgent[], name: string): Map<string, string> {
  const ways: Array<(agent: ChiefAgent) => string> = [
    (agent) => ` on ${computer(agent)}`,
    (agent) => { const at = BEGUN.exec(agent.name)?.[1]; return at ? ` from ${at}` : '' },
    (agent) => (project(agent) && letters(project(agent)) !== letters(name) ? ` in ${project(agent)}` : ''),
    (agent) => (project(agent) && letters(project(agent)) !== letters(name) ? ` in ${project(agent)} on ${computer(agent)}` : ` on ${computer(agent)}`),
    (agent) => `, the ${agent.engine} one`,
  ]
  // Where none tells them all apart: what tells the most, and nothing that is the same for each ("the other web on Mac 3").
  const kinds = (of: (agent: ChiefAgent) => string): number => new Set(agents.map(of)).size
  const way = [...ways].sort((a, b) => kinds(b) - kinds(a)).find((of) => kinds(of) > 1) ?? ((): string => '')
  const count = new Map<string, number>()
  return new Map(agents.toSorted((a, b) => (a.id < b.id ? -1 : 1)).map((agent) => {
    const said = `${name}${way(agent)}`, before = count.get(said) ?? 0
    count.set(said, before + 1)
    return [agent.id, nth(before, said)]
  }))
}

/** Each agent's name, by id. The ones that run have the plain names; one that is closed is "the old" one of them. */
export function namesOf(agents: ChiefAgent[]): Map<string, Name> {
  const names = new Map<string, Name>()
  const taken = new Set<string>()
  /** What those that run are called before they are told apart: a closed one of that name is "the old" one. */
  const running = new Set(agents.filter(runs).map((agent) => letters(shorten(full(agent)))))
  // "Done, it is with 1." and "Shall I tell Yes: …?" tell nobody whom.
  const give = (agent: ChiefAgent, its: string): void => {
    const say = isAWord(joined(its)) ? `agent ${its}` : its
    let name = say
    for (let n = 1; taken.has(letters(name)); n++) name = nth(n, say)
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
    // Two long titles that end alike keep their length: "high" and "low mountain bakery business model".
    for (const same of group.length === 1 ? [group] : groupsOf(group, full)) {
      const name = same.length === group.length ? shorten(full(same[0])) : full(same[0])
      const each = same.length === 1 ? undefined : apart(same, name)
      for (const agent of same) give(agent, each?.get(agent.id) ?? name)
    }
  }
  for (const agent of agents.filter((one) => !runs(one)).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const name = shorten(full(agent))
    give(agent, running.has(letters(name)) ? `the old ${name}` : name)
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
/** What is worked out for a text, kept: the same few words and names meet some ten thousand times in one turn. */
function kept<T>(of: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>()
  return (text) => {
    let one = known.get(text)
    if (one === undefined) {
      if (known.size >= KEPT) known.clear()
      known.set(text, one = of(text))
    }
    return one
  }
}
const KEPT = 5_000
const lettersOf = kept((text) => { const count = new Uint8Array(32); for (let i = 0; i < text.length; i++) count[text.charCodeAt(i) & 31]++; return count })
/** Two texts are no more `like` than this, whatever the order of their letters: found in a tenth of the time. */
function atMost(a: string, b: string): number {
  const one = lettersOf(a), other = lettersOf(b)
  let same = 0
  for (let i = 0; i < 32; i++) same += Math.min(one[i], other[i])
  return same / Math.max(a.length, b.length)
}

/** How a word sounds, roughly: its consonants, with those a transcriber takes for each other made one. */
const sound = kept((word) => letters(word).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
  .replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/ph/g, 'f').replace(/gh/g, '').replace(/tch|ch|sh|j|dge/g, 'x').replace(/ck|qu|q/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/[cg]/g, 'k').replace(/z/g, 's').replace(/v/g, 'f').replace(/d/g, 't').replace(/b/g, 'p')
  .replace(/(?!^)[wyh]/g, '').replace(/[aeiou]+/g, '').replace(/(.)\1+/g, '$1'))
/** Two words a transcriber may take for each other. A short one has to sound the same from its first letter on. */
function sameWord(a: string, b: string): boolean {
  if (a === b || a === `${b}s` || b === `${a}s` || a === b.replace(/y$/, 'ies') || b === a.replace(/y$/, 'ies')) return true
  if (Math.min(a.length, b.length) < 4) return false
  return (atMost(a, b) >= 0.8 && like(a, b) >= 0.8) || (sound(a) === sound(b) && sound(a).length >= 2 && Math.abs(a.length - b.length) <= 2)
}
/** One may be heard as the other: "drop" as "trouble". */
export function soundsLike(a: string, b: string): boolean {
  const one = sound(a), other = sound(b)
  return sameWord(a, b) || (one.length >= 2 && other.length >= 2 && one[0] === other[0] && like(one, other) >= 0.65)
}
/** How much two phrases sound alike with their words run together, 0 to 1. */
export const soundsNear = (a: string, b: string): number => alikeWhole(joined(a), joined(b))
/** How alike two names are when their words run together or split: "Rambo SPM" and "rampOS PM" (measured, 2026-12-29). Below
 *  [least] it is any number below it. */
function alikeWhole(a: string, b: string, least = 0): number {
  const one = sound(a), other = sound(b), whole = atMost(a, b) >= least ? like(a, b) : 0
  return one.length >= 3 && other.length >= 3 && atMost(one, other) * 0.97 >= least ? Math.max(whole, like(one, other) * 0.97) : whole
}

/** A number comes as a word in both languages: "painter two b", "Painter hai B". */
const NUMBERS = new Map(['zero không', 'one một', 'two hai', 'three ba', 'four bốn', 'five năm', 'six sáu', 'seven bảy', 'eight tám', 'nine chín', 'ten mười', 'eleven', 'twelve']
  .flatMap((words, n) => words.split(' ').map((word): [string, string] => [word, String(n)])))
const counted = (word: string): string => NUMBERS.get(word) ?? word

const tokens = (text: string): string[] => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim().split(' ').filter(Boolean)
const telling = (text: string): string[] => tokens(text).filter((word) => !FUNCTION.has(word) && !GENERIC.has(word)).map(counted)
/** Its letters alone, with numbers as digits. */
const joined = (text: string): string => tokens(text).map(counted).join('')

/** How much [said] is this agent's name, 0 to 1. A word that many names share says little. */
function fits(said: string, name: Name, weigh: (word: string) => number): number {
  const whole = Math.max(...[name.say, name.full].map((one) => alikeWhole(joined(said), joined(one))))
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

/** Near enough to be the one, and clear of the next. One that is less near has to be the only one that is near at all. */
const FITS = 0.7, CLEAR = 0.1, NEAR = 0.6, ALONE = 0.2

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
  return among(nearest(some.filter(runs), names, weigh, listed)) ?? none
}

/** Those of [agents] that [said] fits best: one, or some that fit about equally, or none. */
function nearest(agents: ChiefAgent[], names: Map<string, Name>, weigh: (word: string) => number, said: string): ChiefAgent[] {
  if (isNobody(tokens(said))) return []
  const all = agents.map((agent) => ({ agent, score: fits(said, names.get(agent.id)!, weigh) })).sort((a, b) => b.score - a.score)
  if (!all.length) return []
  const [best, next] = all
  if (best.score >= FITS) return all.filter((one) => best.score - one.score < CLEAR).map((one) => one.agent)
  return best.score >= NEAR && joined(said).length >= 6 && best.score - (next?.score ?? 0) >= ALONE ? [best.agent] : []
}

/** Right before an agent's name, with or without "the": "tell dogs to wait". Not "to": that is before what it should do. */
const BEFORE_A_NAME = new Set('tell ask is has does did about with how s from remind and or bảo nhắn với của hỏi kêu nhờ cho và hoặc'.split(' '))
/** Whoever else is spoken of. By its sound alone none of these is a name: "tell them to wait" went to Thyme. */
const NOBODY = new Set('them they team everyone everybody all him her he she it its us we me you i anyone anybody someone somebody nobody people guys folks others other both who nó họ tụi bọn mấy đứa thằng tất cả mọi người ai mình đúng vâng'.split(' '))
const isWhomever = (word: string): boolean => NOBODY.has(word) || FUNCTION.has(word)
const isNobody = (words: string[]): boolean => words.every(isWhomever)
/** It is called as a word is that they say all day, as "everybody" is, or as Chief. */
function isAWord(name: string): boolean { return isEveryday(name) || isWhomever(name) || name === 'chief' }
/** Beside a name, and no part of it unless it is written so. Taken in with it they make another's name by chance: "Ben to" sounds
 *  like Painter, "time doing" like Tasting. */
const BESIDE = new Set('to do does did doing done is are was were has have had can could will would should must the a an this that what how when who why and or not now please it them him her about with for from of on at by if then so là có không đang đã sẽ đi nhé thì với cho bảo hỏi nhắn'.split(' '))
/** So much alike by its letters it is the name all the same: "garden or". */
const SURELY = 0.85
/** "How is doc", of one called Docs. "Time" is no Timer, and "point" no Paint. */
const isWritten = (said: string, name: string): boolean => said === `${name}s` || name === `${said}s` || like(said, name) > 0.8
const AN_AGENT = new Set('agent agents one session harness guy bot thread'.split(' '))
const AN_AGENT_IS = new Set('agent con thằng đứa bên'.split(' '))
/** What only somebody does, and no thing: what stands before it is a name. */
const DOES_AS_ONE = new Set('doing working pass passed waiting asking saying thinking stuck get got hear heard answer answered reply replied say said tell told know knows need needs want wants understand understood listen listening'.split(' '))
const WHOSE = new Set('my our your his her their its some any của cái con'.split(' '))
const DETERMINERS = new Set('the my our that this'.split(' ')), OURS = new Set(['my', 'our']), PLACES = new Set('in on at of from'.split(' '))
/** "What is next?", "what about later?" */
const WHEN = new Set('later now soon today tonight tomorrow yesterday morning evening night week month next last first second third then again sau mai nay'.split(' '))
/** Right after these somebody is meant, whatever they are called, and before these somebody was. */
const TOLD_TO = new Set('tell ask remind message notify bảo nhắn hỏi kêu nhờ dặn'.split(' ')), AS_A_NAME = new Set('doing done ready stuck finished working going up say said think need needs want wants asking waiting writing answer answered agent sao thế xong đang làm'.split(' '))

export interface Mention {
  agent: ChiefAgent
  /** The words it was heard as, in small letters. */
  heard: string
  /** 1: its name, where a name stands. Under SURE it may be a word like any other ("until tomorrow", "Tomorrow list"). */
  score: number
  /** It is called as a word is that they say all day (words.ts). */
  isWord?: true
}
export const SURE = 0.8
/** The name, and no word that only sounds like one: "seat" is Site by 0.84, "ducks" is Docs by 0.95. */
export const EXACT = 0.95
/** The name itself was said, where a name need not stand. */
export const NAMED = 0.7

/**
 * The agents that run and are named in [text], as a transcriber may have written them, the surest first. Several with the same
 * words fit those about equally.
 */
export function mentioned(agents: ChiefAgent[], text: string, of: (agent: ChiefAgent) => boolean = runs): Mention[] {
  const words = tokens(text)
  const alive = agents.filter(of)
  const names = namesOf(agents)
  const weigh = weigher(names)
  const best = new Map<string, Mention>()
  const take = (agent: ChiefAgent, heard: string, score: number, isWord?: true): void => {
    const had = best.get(agent.id)
    if (!had || score > had.score || (score === had.score && heard.length > had.heard.length)) best.set(agent.id, { agent, heard, score, ...(isWord && { isWord }) })
  }
  /** A name stands at [at]: after "tell", "tell the". */
  const stands = (at: number): boolean => { const before = DETERMINERS.has(words[at - 1]) ? words[at - 2] : words[at - 1]; return before !== undefined && BEFORE_A_NAME.has(before) }

  /** Somebody is told or asked something before [at]: there even a word like any other may be a name that was heard wrong, "tell dogs to wait". Elsewhere
   *  it is what it always is: "how good is my cover" was of one called Guide, and of one called "book cover prices" that they had stopped (2026-12-30). */
  const isTold = (at: number): boolean => words.slice(0, at).some((word) => TOLD_TO.has(word))
  /** Or somebody is meant by what they do, from [at] on for so many words: "what is time doing?" of one called Thyme, "did sight get my message?". The code, or
   *  my coat, does nothing of the kind. */
  const isOne = (at: number, length: number): boolean => isTold(at) || (stands(at) && !BEFORE_A_THING.has(words[at - 1]!) && DOES_AS_ONE.has(words[at + length]!))
  /** It is called as a word is that they say all day: only as it is written, and where a name stands, is that the agent. "Tell that one to wait" went
   *  to one called "1", and "yes, but only for the US" was lost to one called "Yes" (2026-12-29). */
  const isWord = (agent: ChiefAgent): boolean => isAWord(joined(names.get(agent.id)!.full))
  const isMeant = (at: number): boolean => {
    const [far, before] = [words[at - 2] ?? '', words[at - 1] ?? ''], after = words[at + 1]
    const isSaidSo = (AN_AGENT_IS.has(before) && before !== 'bên') || (after !== undefined && AN_AGENT.has(after) && !/^ones?$/.test(after))
    // "Tell me", "tell all of them", "is a": with an agent called so these are what they always are.
    if (isWhomever(words[at]!)) return isSaidSo
    return isSaidSo || TOLD_TO.has(before)
      || ((/^(?:is|s|about|does|did|has)$/.test(before) && (before !== 's' || /^(?:how|what|where)$/.test(far))) && (after === undefined ? !WHEN.has(words[at]) : AS_A_NAME.has(after)))
  }
  for (const agent of alive.filter(isWord)) for (const [at, word] of words.entries()) if (counted(word) === joined(names.get(agent.id)!.full) && isMeant(at)) take(agent, word, 1, true)
  const called = alive.filter((agent) => !isWord(agent))

  // "Web in the bakery", "web on the laptop": as Chief says it, with what people put between.
  for (const agent of called) {
    const [, its, place] = /^(?:the (?:other|third|fourth|fifth) )?(.+?) (?:in|on) (.+)$/.exec(names.get(agent.id)!.say) ?? []
    if (its === undefined || place === undefined) continue
    const own = tokens(its), there = tokens(place), is = (some: string[], from: number): boolean => some.every((word, i) => words[from + i] === word)
    for (const from of words.keys()) {
      let at = from + own.length
      if (!is(own, from) || !PLACES.has(words[at]!)) continue
      if (DETERMINERS.has(words[++at]!)) at++
      if (is(there, at)) take(agent, words.slice(from, at + there.length).join(' '), 1)
    }
  }

  // "The desk agent", "that bakery business one", "agent docs", "con docs": said to be an agent, whatever it is called.
  for (const [at, word] of words.entries()) {
    const phrase: string[] = []
    if (AN_AGENT.has(word)) for (let i = at - 1; i >= 0 && phrase.length < 4 && !DETERMINERS.has(words[i]) && !BEFORE_A_NAME.has(words[i]); i--) phrase.unshift(words[i])
    if (!phrase.length && AN_AGENT_IS.has(word) && words[at + 1]) phrase.push(words[at + 1])
    if (!telling(phrase.join(' ')).length) continue
    for (const agent of nearest(called, names, weigh, phrase.join(' '))) take(agent, phrase.join(' '), 0.95)
  }
  /** So many words from a place on, as they are compared: the same for every name. */
  type Window = { said: string; heard: string; isNobody: boolean }
  const windows = words.map(() => [] as Window[])
  const windowOf = (some: string[]): Window => ({ said: some.map(counted).join(''), heard: some.join(' '), isNobody: isNobody(some) })
  const windowAt = (from: number, length: number): Window => windows[from][length] ??= windowOf(words.slice(from, from + length))
  /** So many letters are said one by one from there: "A S D F", as nobody can say asdf. */
  const spelt = words.map((_, at) => { const end = words.findIndex((word, i) => i >= at && counted(word).length > 1); return (end < 0 ? words.length : end) - at })
  for (const agent of called) {
    const name = names.get(agent.id)!
    // "The gateUS TV", of "gateUS Night Shift TV", also as "gate USTV": nobody says the middle of it, and the three that are called "gate"
    // were asked about (2026-12-30).
    const its = telling(name.full), ends = its.length > 2 ? `${its[0]}${its.at(-1)}` : ''
    if (ends) for (let from = 0; from < words.length; from++) for (let length = 2; length <= Math.min(4, words.length - from); length++) if (windowAt(from, length).said === ends && stands(from)) take(agent, windowAt(from, length).heard, 1)
    for (const form of new Set([name.say, name.full])) {
      const whole = joined(form), its = tokens(form), size = its.length
      const takesIn = (word: string): boolean => (BESIDE.has(word) || AS_A_NAME.has(word) || WHOSE.has(word)) && !its.includes(word)
      for (let from = 0; from < words.length; from++) for (let length = 1; length <= Math.min(Math.max(size + 2, spelt[from]), words.length - from); length++) {
        const { said, heard, isNobody } = windowAt(from, length)
        // A name of one word may be a word like any other: "do not touch it".
        if (said === whole) take(agent, heard, size > 1 || stands(from) || words[from + length] === 's' ? 1 : 0.7)
        else if (isNobody || (length > 1 && words.slice(from, from + length).some(takesIn) && like(said, whole) < SURELY)) continue
        else if (whole.length >= 6 && Math.abs(said.length - whole.length) <= whole.length * 0.35) {
          // By its sound alone it is the name only where somebody is told or asked something: elsewhere it has to be written nearly so. "I like the cattle" was of one
          // called Kettle, and "is the car ready?" of one called Garden.
          const isMeantSo = isOne(from, length), alike = isMeantSo ? alikeWhole(said, whole, 0.64) : like(said, whole)
          if (alike >= 0.78 || (alike >= 0.64 && length > 1 && isMeantSo && stands(from) && sound(said)[0] === sound(whole)[0])) take(agent, heard, SURE + alike * 0.15)
        } else if (length === 1 && size === 1 && stands(from) && sameWord(said, whole) && (isTold(from) || (!isEveryday(heard) && !DETERMINERS.has(words[from - 1]!) && (isWritten(said, whole) || isOne(from, length))))) take(agent, said, SURE + alikeWhole(said, whole) * 0.15)
      }
      // Two of its words, one of them its own; or that one alone, where a name stands.
      const own = telling(form)
      if (own.length < 2) continue
      const there = words.flatMap((word, at) => { const is = own.find((one) => one === word || (!NOBODY.has(word) && sameWord(word, one))); return is === undefined ? [] : [{ word, at, is }] })
      // Two of them, and not one twice: "đúng, đúng, thằng" all sound like the "think" of a name (2026-12-29).
      const rare = there.filter(({ word }) => weigh(word) === 1), several = new Set(there.map(({ is }) => is)).size
      if (rare.length && several >= 2 && several / Math.min(own.length, 3) >= 0.6) take(agent, there.map(({ word }) => word).join(' '), SURE)
      else if (rare.length) take(agent, rare[0].word, rare.some(({ word, at, is }) => word.length >= 4 && stands(at) && (isTold(at) || (word === is && !OURS.has(words[at - 1]!)))) ? SURE : 0.5)
    }
  }
  // A name inside another's ("Site" in "Site planner") is not said when the longer one is.
  return [...best.values()].sort((a, b) => b.score - a.score || b.heard.length - a.heard.length)
    .filter((one, index, all) => !all.slice(0, index).some((other) => other.heard !== one.heard && ` ${other.heard} `.includes(` ${one.heard} `)))
}

/** Where a sentence says whom something is for: right behind these. "Tell the desk one to stop", "ask Docs whether", "send that to the shop, please". */
const SAID_TO = [
  /(?<![\p{L}\p{M}])(?:(?:tell|ask|remind|message|notify|inform) )+/iu,
  /(?<![\p{L}\p{M}])(?:send|pass|give|forward|hand|relay|bring) (?:it|this|that|these|those|them|(?:the|my|this|that) \p{L}+)(?: on| along| over)? to /iu,
  /(?<![\p{L}\p{M}])(?:gửi|chuyển|đưa|nhắn|báo) (?:\S+ ){0,3}?(?:cho|tới|đến|sang) /iu,
]
/** Whom it is for ends before these: what comes then is what they are to hear. A name that has one of them is known by the word before it. */
const ENDS_A_PLACE = new Set(('to that about whether if a an the my our your his her its their this these those we i you they he she it there are is was were am be been will would can could shall should may might must have has had do does did going need needs want wants '
  + 'not never no nor don don’t cannot why how what when where which who whom whose again please now then too also just once later today tonight tomorrow instead anyway right as with from because so until till before after while unless and or plus '
  + 'là rằng nhé nha đi giúp luôn ngay với đừng không chưa khỏi hãy cứ và hoặc').split(' '))
const PLACE_WORDS = 8
/** Somebody who is not said, and not the one that was just spoken of: "tell somebody to wait" and "tell the other to wait" went to that one. */
const SOMEBODY = /^(?:(?:some|any|no)(?:body|one)|(?:the )?other(?: one)?|ai đó)$/iu
/** "The first one", "the other": which of some, and nobody's name. */
const WHICH = new Set('first second third fourth last next other new old same right left'.split(' '))
/** The words at that place: a name as it is written, the longest there is, or as many as may be one that was heard otherwise. Undefined: it says so nowhere, says
 *  "them", or nobody can tell where they end. Nor where an agent is named before that in the sentence: in "Docs, tell the sellers to wait" the sellers are a part of
 *  what Docs is to do. [agents]: also those that do not run. */
export function saidTo(agents: ChiefAgent[], text: string): string | undefined {
  const at = SAID_TO.map((where) => where.exec(text)).find((one) => one !== null)
  if (!at) return undefined
  const from = at.index + at[0].length
  // Up to a mark, as it is a name's end wherever it stands: "tell Docs: stop the lamp". A comma is one of a list, "Docs, Ponies".
  const rest = /^[^:;.!?…–]*/u.exec(text.slice(from))![0]
  const words = [...rest.matchAll(/[\p{L}\p{N}\p{M}’']+/gu)].map((one) => ({ word: one[0].toLowerCase(), from: one.index, to: one.index + one[0].length, isBehindAMark: one.index > 0 && rest[one.index - 1] === ' ' && rest[one.index - 2] === ',' }))
  const names = [...namesOf(agents).values()].flatMap(({ say, full: whole }) => [tokens(say), tokens(whole)]), spoken = words.map(({ word }) => tokens(word).join(' '))
  const first = DETERMINERS.has(spoken[0] ?? '') ? 1 : 0
  const written = Math.max(0, ...names.filter((its) => its.length > 0 && its.every((word, i) => spoken[first + i] === word)).map((its) => its.length))
  const inAName = new Set(names.flatMap((its) => its.slice(1).map((word, i) => `${its[i]} ${word}`)))
  let end = first + Math.max(written, 1)
  // "Tell the pony is to wait": nobody says an "is" there, so it is a part of the name.
  const isHeardSo = (i: number): boolean => /^(?:is|are|was)$/.test(spoken[i]!) && spoken[i + 1] === 'to'
  // "Everybody at the garden": the article is within it.
  const isWithin = (i: number): boolean => DETERMINERS.has(spoken[i]!) && PLACES.has(spoken[i - 1]!)
  // "Tell Docs nobody gets a letter": behind a name they are who it speaks of. "The kitchen people" are whom it is for.
  const isOthers = (i: number): boolean => written > 0 && i >= first + written && isOfPeople(spoken[i]!)
  const isEnd = (i: number): boolean => !isHeardSo(i) && !isWithin(i) && (isOthers(i) || (ENDS_A_PLACE.has(spoken[i]!.split(' ')[0]!) && !inAName.has(`${spoken[i - 1]} ${spoken[i]}`)))
  while (end < words.length && !words[end]!.isBehindAMark && !isEnd(end)) end++
  // Several are named in one breath: all of them, for whoever reads them one by one.
  const isList = (words[end]?.isBehindAMark || /^(?:and|or|plus|và|với|hoặc)$/.test(spoken[end] ?? '')) && mentioned(agents, `tell ${rest.slice(words[end]!.from).replace(/^(?:and|or|plus|và|với|hoặc) /iu, '')}`).some(({ score, heard }) => score >= SURE && ` ${spoken.slice(end, end + 6).join(' ')} `.includes(` ${heard} `))
  if (isList) { end++; while (end < words.length && !isEnd(end)) end++ }
  if (!words.length || end > words.length || end > PLACE_WORDS) return undefined
  const said = rest.slice(words[0]!.from, words[end - 1]!.to)
  if ((!telling(said).length || isNobody(tokens(said))) && !SOMEBODY.test(said)) return undefined
  const before = text.slice(0, at.index).split(/[.!?;:…]/).at(-1)!
  return mentioned(agents, before).some(({ score }) => score >= NAMED) ? undefined : said
}

/** One of them and many are one word: "the pony" is Ponies. */
const near = (a: string, b: string): number => (a !== b && (a === b.replace(/y$/, 'ies') || b === a.replace(/y$/, 'ies')) ? EXACT : alikeWhole(a, b))
/** How much of [said] is this name, 0 to 1, and how many of the name's words it is: each once, and one may have been written as two or three, "pack ice" as packIce. */
function covers(said: string[], its: string[]): { score: number; many: number } {
  if (!said.length) return { score: 0, many: 0 }
  const alikes = said.map((_, at) => [1, 2, 3].map((length) => at + length > said.length ? [] : its.map((word) => near(said.slice(at, at + length).join(''), word))))
  const known = new Map<number, { score: number; many: number }>()
  // By where it is and what is left, once each: a name of twelve words that are all alike had it try every order of them.
  const from = (at: number, left: number): { score: number; many: number } => {
    if (at >= said.length) return { score: 0, many: 0 }
    const key = at * 4_096 + left, had = known.get(key)
    if (had) return had
    let best = from(at + 1, left)
    for (const [i, all] of alikes[at]!.entries()) for (const [n, alike] of all.entries()) {
      if (alike < LIKE_A_WORD || !(left & (1 << n))) continue
      const rest = from(at + i + 1, left & ~(1 << n)), score = (i + 1) * alike + rest.score
      if (score > best.score) best = { score, many: rest.many + 1 }
    }
    known.set(key, best)
    return best
  }
  const { score, many } = from(0, (1 << its.length) - 1)
  return { score: score / said.length, many }
}
const LIKE_A_WORD = 0.6, WHOLE_NEAR = 0.5, WHOLE_CLEAR = 0.15, ITS_OWN = 0.9, A_PART = 0.84, NAME_WORDS = 12
/**
 * The agent whose whole name the words at a name's place come nearest to, clear of any other. "The pan ice first opinion" is packIce First Painter Lead, though
 * its first two words alone sound like Ponies: the order was refused four times for that (2026-12-30). One that does not run is the one where it comes
 * clearly nearer than any that does: nobody else is to get what is for it.
 */
export function wholeOf(agents: ChiefAgent[], place: string): ChiefAgent | undefined {
  const [best, next] = nearestWhole(agents.filter(runs), place), off = nearestWhole(agents.filter((one) => !runs(one)), place)[0]
  if (off && off.score >= NAMED && off.score - (best?.score ?? 0) >= WHOLE_CLEAR) return off.agent
  return best && best.score >= WHOLE_NEAR && best.score - (next?.score ?? 0) >= WHOLE_CLEAR ? best.agent : undefined
}
/** Whether those words come clearly nearer to the whole name of another than to [one]'s: to one, or to several that are called nearly the same. */
export function isRatherAnother(agents: ChiefAgent[], place: string, one: ChiefAgent): boolean {
  const all = nearestWhole(agents.filter(runs), place), its = all.find(({ agent }) => agent.id === one.id)
  return all[0] !== undefined && all[0].score >= WHOLE_NEAR && all[0].score - (its?.score ?? 0) >= WHOLE_CLEAR
}
/** Those of [agents] that [text] names in full, in the order it names them: Chief's own words, so nothing is misheard there. */
export function inOrder(agents: ChiefAgent[], text: string): ChiefAgent[] {
  const names = namesOf(agents), forms = agents.flatMap((agent) => { const { say, full: whole } = names.get(agent.id)!; return [say, whole].map((name) => ({ agent, name: ` ${tokens(name).join(' ')} ` })) })
  let left = ` ${tokens(text).join(' ')} `
  const found = new Map<ChiefAgent, number>()
  // The longest first: "Site" stands in "Site planner" as well.
  for (const { agent, name } of forms.sort((a, b) => b.name.length - a.name.length)) {
    const at = name.trim() ? left.indexOf(name) : -1
    if (at < 0) continue
    if (!found.has(agent)) found.set(agent, at)
    left = `${left.slice(0, at + 1)}${'·'.repeat(name.length - 2)}${left.slice(at + name.length - 1)}`
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([agent]) => agent)
}
/** Some people are a part of it: whoever they are, no agent. "Everybody at the garden" was for one called Garden monitor. */
export const isOfPeople = (place: string): boolean => /(?<!\p{L})(?:every(?:body|one)|any(?:body|one)|some(?:body|one)|no(?:body| one)|people|guys|folks|mọi người|ai đó)(?!\p{L})/iu.test(place)
/** What people say around a name that they answer with, and commas beside it. */
const AROUND = /^(?:(?:no|yes|yeah|oh|uh|um|well|sorry|i mean|i meant|i said|it s|it's|for|to|không|ừ|là)(?:[, ]+))+|[,.!? ]+(?:please|then|nhé|nha)?[.!? ]*$/giu
export const bareName = (said: string): string => said.trim().replace(AROUND, '')
/** Several in one breath: none of them is all of it. */
const A_LIST = /,|(?<![\p{L}\p{M}])(?:and|or|plus|và|với|cùng|hoặc|hay)(?![\p{L}\p{M}])/iu
/** How near those words come to each whole name, the nearest first. Nothing for a list, or "the first one". Two words of a name have to be there, or one
 *  and nothing else, "the pack ice one", or all that was said is as near as a name has to be: "a friend" is half of "first", and no agent's name. */
function nearestWhole(agents: ChiefAgent[], place: string): Array<{ agent: ChiefAgent; score: number }> {
  const said = telling(place).slice(0, PLACE_WORDS), names = namesOf(agents)
  if (A_LIST.test(place) || said.every((word) => WHICH.has(word))) return []
  return agents.map((agent) => {
    const { say, full: whole } = names.get(agent.id)!
    return { agent, score: Math.max(...[say, whole].map((form) => {
      const its = telling(form).slice(0, NAME_WORDS), { score, many } = covers(said, its), all = alikeWhole(joined(place), joined(form))
      // "The site one" is Site before it is Site planner.
      const part = many >= 2 ? score : score >= ITS_OWN ? score * (its.length > 1 ? A_PART : 1) : 0
      return Math.max(part, all >= NAMED ? all : 0)
    })) }
  }).sort((a, b) => b.score - a.score)
}

/** Right before the name of one that something is done with: "stop Site". */
const DONE_WITH = new Set('stop pause start restart resume wake close open for from to dừng mở tắt bật chạy cho'.split(' '))
/** The agents that do not run and are named in [text] where a name stands, while no running one is: nothing reaches them. "Tell
 *  Site to stop" went to the only one that ran. */
export function restingIn(agents: ChiefAgent[], text: string): ChiefAgent[] {
  const words = tokens(text), said = words.join(' ')
  const stands = (heard: string): boolean => { const at = said.indexOf(heard); if (at < 0) return false; const before = said.slice(0, at).trim().split(' ').filter((word) => word && !DETERMINERS.has(word)).at(-1); return before === undefined || BEFORE_A_NAME.has(before) || DONE_WITH.has(before) }
  return mentioned(agents, text, (agent) => !runs(agent)).filter((one) => one.score >= NAMED && stands(one.heard)).map((one) => one.agent)
}

/** Those that run and are named in what Chief said itself, in that order: its names are written as they are, so nothing is matched
 *  by sound ("said" is no Site). */
export function namedIn(agents: ChiefAgent[], text: string): ChiefAgent[] {
  const said = ` ${tokens(text).join(' ')} `, names = namesOf(agents)
  return agents.filter(runs).map((agent) => ({ agent, at: said.indexOf(` ${tokens(names.get(agent.id)!.say).join(' ')} `) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ agent }) => agent)
}

/** Whom they name for sure: [one] each, or [either] of a few that their words fit about equally. */
export function named(agents: ChiefAgent[], text: string): { one: Mention[]; either: Mention[][] } {
  const groups = new Map<string, Mention[]>()
  for (const mention of mentioned(agents, text)) if (mention.score >= SURE) groups.set(mention.heard, [...groups.get(mention.heard) ?? [], mention])
  // Its very name is nobody else's: "Gardener 1" beside a Gardener 4.
  const all = [...groups.values()].map((group) => group.filter((one) => one.score === group[0].score || (group[0].score < 1 && group[0].score - one.score < CLEAR)))
  return { one: all.filter((group) => group.length === 1).map(([only]) => only), either: all.filter((group) => group.length > 1) }
}

const EACH = /^(?:all|both|every one|each|all (?:of (?:them|those)|two|three|four)|both of them|cả (?:hai|ba|bốn|đám)|tất cả|hết)$/u
const NTH: Array<[RegExp, (n: number) => number]> = [[/^(?:first|former|number 1|số 1|1|đầu|đầu tiên|thứ nhất|thứ 1|trước)(?: [23])?$/u, () => 0], [/^(?:second|number 2|số 2|2|thứ hai|thứ 2)(?: [23])?$/u, () => 1], [/^(?:third|number 3|số 3|3|thứ ba|thứ 3)(?: 3)?$/u, () => 2], [/^(?:last|latter|cuối|cuối cùng|sau)(?: [23])?$/u, (n) => n - 1]]
/** Which of [some] they say: by its place, by what only its name has, or by where it stood as Chief named them. 'each': all. Undefined: they do not say. */
export function whichOf(agents: ChiefAgent[], some: string[], heard: string): string | 'each' | undefined {
  const names = namesOf(agents), of = some.flatMap((id) => { const name = names.get(id); return name ? [{ id, words: tokens(name.say).filter((word) => !FUNCTION.has(word)) }] : [] })
  const said = tokens(heard).filter((word) => !FUNCTION.has(word) && !/^(?:uh+|um+|oh|ok|okay|please|thanks|one|agent|tell|cái|con|đi|nhé|bảo)$/.test(word)).map(counted), all = said.join(' ')
  if (EACH.test(tokens(heard).join(' '))) return 'each'
  const nth = NTH.find(([way]) => way.test(all))?.[1](of.length)
  if (nth !== undefined) return of[nth]?.id
  // Nothing but its name, or a part of it that no other has.
  const own = of.filter(({ words }) => said.length > 0 && said.every((word) => words.some((one) => counted(one) === word)) && said.some((word) => of.filter((other) => other.words.some((one) => counted(one) === word)).length === 1))
  return own.length === 1 ? own[0]!.id : undefined
}
