/**
 * What each agent is called: one name to say, made here once for Talk, Think and a decision alike, and found again in what
 * the person said, which reaches us through a transcriber that knows no names ("chip cable" for "chief-cable").
 *
 * A title is what a person or an agent once typed, or a terminal's ("user@host:~/work/shop-planner-2026-08-14-09-32"). Said
 * aloud it has no path, host, date, id or shortcut, and no more than about four words.
 */
import type { ChiefAgent } from '../types.js'
import { literalName } from './literal.js'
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
/** What made [agent], in which app it is, and on which computer, for a model. The app only where not all of [agents] are in Harness. */
export const madeBy = (agent: ChiefAgent, agents: readonly ChiefAgent[]): string => `${agent.engine}${agents.some(({ app }) => app !== undefined) ? ` in ${appOf(agent)}` : ''} on ${agent.machineName}`
const appOf = ({ app }: ChiefAgent): string => app ?? 'Harness'
/** "This Mac", in an agent's words, is the one it runs on, and they may sit at another. */
const THIS_ONE = /(?<![\p{L}\p{M}\p{N}])(?:(?:this|the local) (?:mac(?:book)?(?: (?:mini|studio|pro|air))?|computer|laptop|pc|machine(?! learning))|(?:cái |con )?(?:máy(?: tính)?|mac|laptop) này)(?![\p{L}\p{M}\p{N}])/giu
export const atItsComputer = (text: string, agent: ChiefAgent): string => text.replace(THIS_ONE, (said) => {
  const name = computer(agent)
  return /^\p{Lu}/u.test(said) ? name.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) : name
})
export const project = (agent: ChiefAgent): string => tidy(lastFolder(agent.folder))
const runs = (agent: Pick<ChiefAgent, 'state'>): boolean => agent.state !== 'stopped' && agent.state !== 'gone'
const ORDER = ['', 'the other ', 'the third ', 'the fourth ', 'the fifth ']
/** "The other Claude Code one", and not "the other the Claude Code one". */
const nth = (before: number, said: string): string => `${ORDER[before] ?? `number ${before + 1} of `}${before ? said.replace(/^the /, '') : said}`
/** What Harness calls one until it has a title: "Claude Code harness 12-29 21:40". */
const BEGUN = /^.+ harness \d{1,2}-\d{1,2} (\d{1,2}:\d{2})(?::\d{2})?$/

/** Those of one name, told apart as a person would: the computer, the app, the project, the kind. Never an id. */
function apart(agents: ChiefAgent[], name: string): Map<string, string> {
  const ways: Array<(agent: ChiefAgent) => string> = [
    (agent) => ` on ${computer(agent)}`,
    (agent) => ` in ${appOf(agent)}`,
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

/** Those of [agents] that run and have the very name of [agent], itself left out. */
export const twinsOf = (agent: ChiefAgent, agents: ChiefAgent[]): ChiefAgent[] => { const its = letters(shorten(full(agent))); return agents.filter((one) => one.id !== agent.id && runs(one) && letters(shorten(full(one))) === its) }
/** What [namesOf] calls a closed one where another of its name runs: "the other old Garden", "number 6 of old Garden". */
const AN_OLD_ONE = /^(?:the (?:other |third |fourth |fifth )?|number \d+ of )old /u
/** Each agent's name, by id. The ones that run have the plain names; one that is closed is "the old" one of them. */
export function namesOf(agents: ChiefAgent[]): ReadonlyMap<string, Name> {
  // Asked for some hundred times in one turn, and of a long answer in many pieces some ten thousand: that had taken seconds (2027-01-02).
  const had = made.findIndex(({ of }) => of.length === agents.length && agents.every((agent, i) => isNamedAs(agent, of[i]!)))
  if (had !== 0) made.unshift(had > 0 ? made.splice(had, 1)[0]! : { of: agents.map(({ id, name, folder, engine, machineName, app, state }) => ({ id, name, folder, engine, machineName, app, state })), names: namedAnew(agents) })
  made.length = Math.min(made.length, LISTS)
  return made[0]!.names
}
/** All that a name is made of. An agent changes in place, so it is held against what it was. */
type Made = Pick<ChiefAgent, 'id' | 'name' | 'folder' | 'engine' | 'machineName' | 'app' | 'state'>
const isNamedAs = (agent: ChiefAgent, was: Made): boolean => agent.id === was.id && agent.name === was.name && agent.folder === was.folder && agent.engine === was.engine && agent.machineName === was.machineName && agent.app === was.app && runs(agent) === runs(was)
/** The same agents come in some orders, and those that run by themselves. */
const LISTS = 6
const made: Array<{ of: Made[]; names: ReadonlyMap<string, Name>; says?: ReadonlyMap<string, string> }> = []
function namedAnew(agents: ChiefAgent[]): Map<string, Name> {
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
export const handles = (agents: ChiefAgent[]): ReadonlyMap<string, string> => { const names = namesOf(agents); return made[0]!.says ??= new Map([...names].map(([id, name]) => [id, name.say])) }
/** What only tells one from its namesakes: "the old Garden", "the other web on Mac 3", "number 6 of old Garden". */
const TOLD_APART = /^(?:the (?:(?:other|third|fourth|fifth) )?(?:old )?|number \d+ of (?:old )?)/u
export const bareName = (say: string): string => say.replace(TOLD_APART, '')
/** What all [agents] are called, without that: for who looks at each word of it. With one closed Kite "old" was a word of a name, and "but not the old can" was lost behind a yes (2027-01-02). */
export const nameWords = (agents: ChiefAgent[]): string[] => [...new Set([...handles(agents).values()].map(bareName))]
/** Behind the name of somebody, and not of a thing: "the old garden photos" are no agent's. Nor is "in the old garden" somebody. */
const ENDS_NAME = "(?=\\s*(?:[,.;:!?…]|$)|['’]s |\\s+(?:is|was|isn|has|needs?|can|could|should|shouldn|must|may|will|would|to|and|or|not|but|for|on|in|please|again|this|instead|và|mà|thì|nhé)(?![\\p{L}\\p{N}]))", NO_PLACE = '(?<!(?<![\\p{L}\\p{N}])(?:in|on|at|near|by|from|behind|around|inside|outside|into|trong|ở) (?:the |that |this |my |our )?)'
/** Where they do call one of those apart by that, it is a word of its name: "old" of "Not that old Kite, the new one.", "other" of "the other web". */
export const apartIn = (agents: ChiefAgent[], text: string): string[] => {
  if (!/(?:old|other|third|fourth|fifth|number \d+ of) /iu.test(text)) return []
  const names = new Set([...namesOf(agents).values()].flatMap(({ say, full }) => (bareName(say) === say ? [] : [bareName(say), full, shorten(full)])))
  return names.size ? [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${NO_PLACE}((?:old|other|third|fourth|fifth|number \\d+ of)(?: old)?) (?:${[...names].map((name) => literalName(name)).join('|')})${ENDS_NAME}`, 'giu'))].map(([, its]) => its!) : []
}
const COUNTED = /^(?:number \d+ of|the (?:third|fourth|fifth)) /
/** Those of [handles] that a person can be told by: "number 6 of old Shop" says to nobody which. */
export const tellable = (agents: ChiefAgent[]): Map<string, string> => new Map([...namesOf(agents)].filter(([, { say, full }]) => !COUNTED.test(say) || COUNTED.test(full)).map(([id, { say }]) => [id, say]))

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
export function kept<T>(of: (text: string) => T): (text: string) => T {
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
export function sameWord(a: string, b: string): boolean {
  if (a === b || a === `${b}s` || b === `${a}s`) return true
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
/** By what [namesOf] gives, which is the same until one of the agents changes: an order asks for it at every reading (2027-01-02). */
const weighers = new WeakMap<ReadonlyMap<string, Name>, (word: string) => number>()
const weigher = (names: ReadonlyMap<string, Name>, agents: ChiefAgent[]): ((word: string) => number) => {
  const known = weighers.get(names)
  if (known) return known
  // A closed one of a name that is there already makes none of its words less its own: with "side" in forty closed north-sides "tell Site …" named nobody (2027-01-02).
  const had = new Set(agents.filter(runs).map(({ id }) => joined(names.get(id)!.full))), isNew = (name: string): boolean => !had.has(name) && !!had.add(name)
  const all = agents.filter((agent) => runs(agent) || isNew(joined(names.get(agent.id)!.full))).map(({ id }) => names.get(id)!).map((name) => [...new Set([...telling(name.say), ...telling(name.full)])])
  const weigh = kept((word) => { const many = all.filter((one) => one.some((other) => sameWord(word, other))).length; return many ? 1 / many : 0 })
  weighers.set(names, weigh)
  return weigh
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
  const weigh = weigher(names, agents)
  return among(nearest(some.filter(runs), names, weigh, listed)) ?? none
}

/** Those of [agents] that [said] fits best: one, or some that fit about equally, or none. */
function nearest(agents: ChiefAgent[], names: ReadonlyMap<string, Name>, weigh: (word: string) => number, said: string): ChiefAgent[] {
  if (isNobody(tokens(said))) return []
  const all = agents.map((agent) => ({ agent, score: fits(said, names.get(agent.id)!, weigh) })).sort((a, b) => b.score - a.score)
  if (!all.length) return []
  const [best, next] = all
  if (best.score >= FITS) return all.filter((one) => best.score - one.score < CLEAR).map((one) => one.agent)
  return best.score >= NEAR && joined(said).length >= 6 && best.score - (next?.score ?? 0) >= ALONE ? [best.agent] : []
}

/** Right before an agent's name, with or without "the": "tell dogs to wait". Not "to": that is before what it should do. */
const BEFORE_A_NAME = new Set('tell ask is has does did about with how s from remind and or bảo nhắn nhắc với của hỏi kêu nhờ cho và hoặc'.split(' '))
/** Whoever else is spoken of. By its sound alone none of these is a name: "tell them to wait" went to Thyme. */
const NOBODY = new Set('them they team everyone everybody all him her he she it its us we me you i anyone anybody someone somebody nobody people guys folks others other both who nó họ tụi bọn mấy đứa thằng tất cả mọi người ai mình đúng vâng'.split(' '))
const isWhomever = (word: string): boolean => NOBODY.has(word) || FUNCTION.has(word)
/** What stands behind those: "Don't ask me again." asked for one called Magician, and an order could have gone there (2026-12-31). */
const BEHIND_WHOM = new Set('again later first now too twice'.split(' '))
const isNobody = (words: string[]): boolean => words.every((word, i) => isWhomever(word) || (i > 0 && BEHIND_WHOM.has(word)))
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
/** How a thing is: a colour, a size, its age. */
const TELLS_HOW = new Set('red green blue yellow orange purple pink brown black white gray grey gold silver dark light big small large little tiny huge long short tall high low wide thin thick old new young last next first second third fourth fifth đỏ xanh vàng cam tím hồng nâu đen trắng xám lớn to nhỏ bé dài ngắn cao thấp cũ mới'.split(' '))
/** What [namesOf] puts before a name to tell it from others of it. */
const TELLS_APART = new Set('the old other third fourth fifth number of'.split(' '))
const AN_AGENT_IS = new Set('agent con thằng đứa bên'.split(' '))
/** What only somebody does, and no thing: what stands before it is a name. */
const DOES_AS_ONE = new Set('doing working pass passed waiting asking saying thinking stuck get got hear heard answer answered reply replied say said tell told know knows need needs want wants understand understood listen listening'.split(' '))
const WHOSE = new Set('my our your his her their its some any của cái con'.split(' '))
const DETERMINERS = new Set('the my our that this'.split(' ')), OURS = new Set(['my', 'our']), PLACES = new Set('in on at of from'.split(' '))
/** "What is next?", "what about later?" */
const WHEN = new Set('later now soon today tonight tomorrow yesterday morning evening night week month next last first second third then again sau mai nay'.split(' '))
/** Right after these somebody is meant, whatever they are called, and before these somebody was. */
const TOLD_TO = new Set('tell ask remind message notify bảo nhắn nhắc hỏi kêu nhờ dặn'.split(' ')), AS_A_NAME = new Set('doing done ready stuck finished working going up say said think need needs want wants asking waiting writing answer answered agent sao thế xong đang làm'.split(' '))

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
  const weigh = weigher(names, agents)
  const best = new Map<string, Mention>()
  /** Who is called by their very name, at the head of a clause: "Bakery, …", "Hey Bakery, …". In "open the bakery" it is a place. */
  const itself = new Map<string, string>(), heads = new Set<number>()
  let head = 0, first = Infinity
  for (const clause of text.split(/[.,;:!?…]+/u)) { heads.add(head); head += tokens(clause).length }
  const isCalled = (at: number, length: number): boolean => heads.has(at) || /^(?:have|let)$/u.test(words[at - 1] ?? '') || (heads.has(at - 1) && heads.has(at + length) && !FUNCTION.has(words[at - 1]!))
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

  /** One word that only tells how it is, of a name with more, before "one": "a red one" is a thing, and no Big red barn, which got the order of another unasked (2027-01-02). Where somebody is told it is that agent, "tell the red one to rest";
   *  "the red one" that is all they say may be, as the answer to which, and is a guess. */
  const isMere = (agent: ChiefAgent, phrase: string[], at: number): boolean => {
    if (!/^ones?$/u.test(words[at]!)) return false
    const its = telling(names.get(agent.id)!.full), own = phrase.filter((word) => its.some((one) => sameWord(word, one)))
    return its.length > 1 && own.every((word) => TELLS_HOW.has(word) || /^\d+$/u.test(counted(word))) && !stands(at - phrase.length)
  }
  const isWholeClause = (at: number, length: number): boolean => DETERMINERS.has(words[at - length - 1]!) && heads.has(at - length - 1) && (at + 1 === words.length || heads.has(at + 1))
  // "The desk agent", "that bakery business one", "agent docs", "con docs": said to be an agent, whatever it is called.
  for (const [at, word] of words.entries()) {
    const phrase: string[] = []
    if (AN_AGENT.has(word)) for (let i = at - 1; i >= 0 && phrase.length < 4 && !DETERMINERS.has(words[i]) && !BEFORE_A_NAME.has(words[i]); i--) phrase.unshift(words[i])
    if (!phrase.length && AN_AGENT_IS.has(word) && words[at + 1]) phrase.push(words[at + 1])
    if (!telling(phrase.join(' ')).length) continue
    // "The old one" and "the third one" are things too, and no closed agent that is called "the third old Garden" to tell it from others.
    const some = phrase.every((one) => TELLS_APART.has(one)) ? called.filter((agent) => runs(agent) || tokens(names.get(agent.id)!.full).some((one) => phrase.includes(one))) : called
    for (const agent of nearest(some, names, weigh, phrase.join(' '))) take(agent, phrase.join(' '), isMere(agent, phrase, at) ? (isWholeClause(at, phrase.length) ? NAMED : 0.5) : 0.95)
  }
  /** So many words from a place on, as they are compared: the same for every name. */
  type Window = { said: string; heard: string; isNobody: boolean }
  const windows = words.map(() => [] as Window[])
  const windowOf = (some: string[]): Window => ({ said: some.map(counted).join(''), heard: some.join(' '), isNobody: isNobody(some) })
  const windowAt = (from: number, length: number): Window => windows[from][length] ??= windowOf(words.slice(from, from + length))
  /** So many letters are said one by one from there: "A S D F", as nobody can say asdf. */
  const spelt = words.map((_, at) => { const end = words.findIndex((word, i) => i >= at && counted(word).length > 1); return (end < 0 ? words.length : end) - at })
  /** Where the very name of one that runs stands, and whether it is surely a name there. */
  let taken_: Array<Array<{ id: string; isSure: boolean }>> | undefined
  const taken = (): NonNullable<typeof taken_> => {
    if (taken_) return taken_
    taken_ = words.map(() => [])
    for (const agent of called.filter(runs)) for (const form of new Set([names.get(agent.id)!.say, names.get(agent.id)!.full])) {
      const whole = joined(form), size = tokens(form).length
      for (const from of words.keys()) for (let length = 1; length <= Math.min(size, words.length - from); length++) if (windowAt(from, length).said === whole)
        for (let at = from; at < from + length; at++) taken_[at]!.push({ id: agent.id, isSure: size > 1 || stands(from) || isCalled(from, length) })
    }
    return taken_
  }
  /** What is said at [places] is another's very name, with nothing beside it that is of this one's: the "Docs in" of "ask Docs in the morning" sounds like Attic fan, which was asked to do a part of it, and "Garden, print …" was of a closed Garden 2,
   *  and went to nobody (2027-01-02). Of two that run, "Garden to" may still be Garden 2. */
  const isAnothers = (agent: ChiefAgent, places: number[]): boolean => {
    const theirs = places.filter((at) => taken()[at]!.some(({ id, isSure }) => id !== agent.id && (isSure || !runs(agent))))
    if (!theirs.length) return false
    const { say, full } = names.get(agent.id)!, its = new Set([...tokens(say), ...tokens(full), ...(runs(agent) ? [] : ['old', 'closed', 'cũ'])].map(counted)), isIts = (at: number): boolean => its.has(counted(words[at]!))
    return !(runs(agent) && theirs.some(isIts)) && !places.some((at) => !theirs.includes(at) && !FUNCTION.has(words[at]!) && isIts(at))
  }
  for (const agent of called) {
    const name = names.get(agent.id)!
    // "Tell old Garden", "bảo Garden cũ": where a name stands, that is "the old Garden" too.
    if (!runs(agent) && name.say.startsWith('the old ')) {
      const its = tokens(name.say).slice(2)
      for (const way of [['old', ...its], ['closed', ...its], ['the', 'closed', ...its], [...its, 'cũ']]) for (const from of words.keys()) if (stands(from) && way.every((word, i) => words[from + i] === word)) take(agent, way.join(' '), 1)
    }
    // "The gateUS TV", of "gateUS Night Shift TV", also as "gate USTV": nobody says the middle of it, and the three that are called "gate"
    // were asked about (2026-12-30).
    const its = telling(name.full), ends = its.length > 2 ? `${its[0]}${its.at(-1)}` : ''
    if (ends) for (let from = 0; from < words.length; from++) for (let length = 2; length <= Math.min(4, words.length - from); length++) if (windowAt(from, length).said === ends && stands(from)) take(agent, windowAt(from, length).heard, 1)
    // The old one is that only as it is said: "told Garden" sounds like it, and "Garden removes the old menu" has both its words.
    const isOld = !runs(agent) && AN_OLD_ONE.test(name.say)
    for (const form of new Set([name.say, name.full])) {
      const whole = joined(form), its = tokens(form), size = its.length
      const near = (from: number, length: number, heard: string, score: number): void => { if (!isAnothers(agent, Array.from({ length }, (_, i) => from + i))) take(agent, heard, score) }
      const takesIn = (word: string): boolean => (BESIDE.has(word) || AS_A_NAME.has(word) || WHOSE.has(word)) && !its.includes(word)
      for (let from = 0; from < words.length; from++) for (let length = 1; length <= Math.min(Math.max(size + 2, spelt[from]), words.length - from); length++) {
        const { said, heard, isNobody } = windowAt(from, length)
        // A name of one word may be a word like any other: "do not touch it".
        if (said === whole) { if (isCalled(from, length)) { itself.set(agent.id, heard); first = Math.min(first, from) } take(agent, heard, size > 1 || stands(from) || words[from + length] === 's' ? 1 : 0.7) }
        else if (isOld && form !== name.full) continue
        else if (isNobody || (length > 1 && words.slice(from, from + length).some(takesIn) && like(said, whole) < SURELY)) continue
        else if (whole.length >= 6 && Math.abs(said.length - whole.length) <= whole.length * 0.35) {
          // By its sound alone it is the name only where somebody is told or asked something: elsewhere it has to be written nearly so. "I like the cattle" was of one
          // called Kettle, and "is the car ready?" of one called Garden.
          const isMeantSo = isOne(from, length), alike = isMeantSo ? alikeWhole(said, whole, 0.64) : like(said, whole)
          if (alike >= 0.78 || (alike >= 0.64 && length > 1 && isMeantSo && stands(from) && sound(said)[0] === sound(whole)[0])) near(from, length, heard, SURE + alike * 0.15)
        } else if (length === 1 && size === 1 && stands(from) && sameWord(said, whole) && (isTold(from) || (!isEveryday(heard) && !DETERMINERS.has(words[from - 1]!) && (isWritten(said, whole) || isOne(from, length))))) near(from, length, said, SURE + alikeWhole(said, whole) * 0.15)
      }
      // Two of its words, one of them its own; or that one alone, where a name stands.
      const own = telling(form)
      if (own.length < 2 || (isOld && form !== name.full)) continue
      const there = words.flatMap((word, at) => { const is = own.find((one) => one === word || (!NOBODY.has(word) && sameWord(word, one))); return is === undefined ? [] : [{ word, at, is }] })
      // Two of them, and not one twice: "đúng, đúng, thằng" all sound like the "think" of a name (2026-12-29).
      const rare = there.filter(({ word }) => weigh(word) === 1), several = new Set(there.map(({ is }) => is)).size
      if (!rare.length || isAnothers(agent, there.map(({ at }) => at))) continue
      if (several >= 2 && several / Math.min(own.length, 3) >= 0.6) take(agent, there.map(({ word }) => word).join(' '), SURE)
      else take(agent, rare[0].word, rare.some(({ word, at, is }) => word.length >= 4 && stands(at) && (isTold(at) || (word === is && !OURS.has(words[at - 1]!)))) ? SURE : 0.5)
    }
  }
  // "Bakery, pay the baker.": it is called by its name, and the baker is somebody else. He had been taken for Bakery, and its own order went to another with theirs (2027-01-02).
  // In "tell the baker to come. Bakery opens early." nobody was called before the baker is told, and he is asked about: "Bakery?".
  const isTeller = (word: string): boolean => TOLD_TO.has(word) || /^(?:have|let|get)$/u.test(word)
  const isToldFirst = (heard: string): boolean => { const its = heard.split(' '), at = words.findIndex((_, i) => its.every((word, n) => words[i + n] === word)); return at >= 0 && at < first && isTeller((DETERMINERS.has(words[at - 1]!) ? words[at - 2] : words[at - 1]) ?? '') }
  for (const [id, heard] of itself) { const one = best.get(id)!; if (!` ${one.heard} `.includes(` ${heard} `) && !isToldFirst(one.heard)) best.set(id, { ...one, heard }) }
  // One that is closed is meant only where they say that it is the old one. "Ask Garden to …, and Bakery to …" was of two that were closed, as they had the same names, and the order for the running Bakery
  // was lost without a word (2027-01-01). A closed Gordon stays beside a running Garden: that is another name.
  const all = [...best.values()], isBehind = (one: Mention): boolean => !runs(one.agent) && all.some((other) => other.heard === one.heard && runs(other.agent) && other.score >= one.score)
  // "Ask Garden to draw what the old Garden had.": the one that runs is named too, by itself.
  const alone = (one: Mention, other: Mention): boolean => runs(one.agent) && (runs(other.agent) ? isToldToo(one, other) : ` ${words.join(' ')} `.replaceAll(` ${other.heard} `, ' | ').includes(` ${one.heard} `))
  /** "Tell PM-Ribbon to print the map. Tell Ribbon to pay the baker.": one inside the other, and each is told something by its own name. All of it had gone to the first (2027-01-02). */
  const isToldToo = (one: Mention, other: Mention): boolean => one.heard === tokens(names.get(one.agent.id)!.say).join(' ') && text.split(/[.,;:!?…]+/u).some((clause) => {
    const [before, ...behind] = ` ${tokens(clause).join(' ')} `.replaceAll(` ${other.heard} `, ' | ').split(` ${one.heard} `)
    const last = before!.trim().split(' ').filter((word) => !DETERMINERS.has(word)).at(-1)
    return behind.length > 0 && (!last || isTeller(last) || /^(?:and|or|then|but|hey|ok|okay|please|not|except|told|asked|can|could|should|would|will|và|còn|rồi|với|hay|trừ)$/u.test(last))
  })
  // A name inside another's ("Site" in "Site planner") is not said when the longer one is.
  return all.filter((one) => !isBehind(one)).sort((a, b) => b.score - a.score || b.heard.length - a.heard.length)
    .filter((one, index, all) => !all.slice(0, index).some((other) => other.heard !== one.heard && ` ${other.heard} `.includes(` ${one.heard} `) && !alone(one, other)))
}

const unmarked = (word: string): string => word.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
/** They said its name as it is written, or words of it, and nothing that only sounds so: "Gordon" is no Garden. A recognizer that listens in English writes no marks. */
export function isItsName(agents: ChiefAgent[], { agent, heard }: Pick<Mention, 'agent' | 'heard'>): boolean {
  const name = namesOf(agents).get(agent.id)!, own = [name.say, name.full].flatMap((one) => [...tokens(one).map(counted), joined(one)]), its = telling(name.full), words = tokens(heard).filter((word) => !FUNCTION.has(word) && !GENERIC.has(word))
  const is = (word: string): boolean => own.some((one) => [one, `${one}s`, unmarked(one)].includes(word) || one === `${word}s`)
  return is(joined(heard)) || ` ${tokens(heard).join(' ')} `.includes(` ${tokens(name.say).join(' ')} `) || joined(heard) === `${its[0]}${its.at(-1)}` || (words.length > 0 && words.every((word) => is(counted(word))))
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
const NTH: Array<[RegExp, (n: number) => number]> = [[/^(?:first|number 1|1|đầu|đầu tiên|thứ nhất)$/u, () => 0], [/^(?:second|number 2|2|thứ hai|thứ 2)$/u, () => 1], [/^(?:third|number 3|3|thứ ba|thứ 3)$/u, () => 2], [/^(?:last|cuối|cuối cùng)$/u, (n) => n - 1]]
/** They say it by its place, or say all of them: that is of those they were told, and of no others. */
export const byPlace = (heard: string): boolean => { const said = tokens(heard).join(' '); return EACH.test(said) || NTH.some(([way]) => way.test(said.replace(/^the | one$/gu, ''))) }
/** Nothing is in [heard] but words of the names of [some]. "What is the bakery one" has more, though it is all little words. */
export function onlyNames(agents: ChiefAgent[], some: string[], heard: string): boolean {
  const names = namesOf(agents), own = new Set(some.flatMap((id) => tokens(names.get(id)?.say ?? '')).map(counted))
  return tokens(heard).filter((word) => !/^(?:the|one|agent|con|cái)$/.test(word)).every((word) => own.has(counted(word)))
}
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
