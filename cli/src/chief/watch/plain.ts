/** What Chief's parts write of themselves, as the person reads it: no ids, no message numbers, no names of parts. */
const MOST = 400

/** Its sentences, without code, tables and marks. */
function sentences(text: string): string[] {
  const found: string[] = []
  let fence = false
  for (const raw of bounded(text).split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) { fence = !fence; continue }
    if (fence || !line || line.startsWith('|')) continue
    let rest = line.replace(/^(?:[-*•>]|\d{1,3}[.)]|#{1,6})\s+/, '').replace(/[*_`]{1,3}/g, (marks, at: number, all: string) => (marks === '_' && /\w/.test(all[at - 1] ?? '') && /\w/.test(all[at + 1] ?? '') ? marks : ''))
    // It ends where a mark is followed by a blank: "3.2" and "x.md" go on.
    for (let end = /[.!?…]["”’)]*\s/u.exec(rest); end; end = /[.!?…]["”’)]*\s/u.exec(rest)) { found.push(rest.slice(0, end.index + end[0].length)); rest = rest.slice(end.index + end[0].length) }
    found.push(rest)
  }
  return found.map(squeezed).filter((one) => /\p{L}/u.test(one))
}
export const short = (text: string, most = MOST): string => { const one = squeezed(text); return one.length <= most ? one : `${one.slice(0, most - 1).replace(/\s+\S*$/, '')}…` }

const COMMON = new Set(('the and that this was were with from have has had not but for you your are what when which who why how did does done should would could about there their they them then than been being just only also into over more most some any all its it is said says say saw told tell chief wrong right agent agents know known because after before already still never ever really '
  + 'không của cho với này rồi đang được một những các như thì khi nào sao vậy phải chưa còn anh em tôi mình nói biết').split(' '))
/** The words that carry a note's meaning, and numbers. */
export const telling = (text: string): string[] => [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => (word.length > 3 || /\d/.test(word)) && !COMMON.has(word)))]
/** "releases" is in what says "release": the start of a word is enough. */
export const has = (text: string, word: string): boolean => text.includes(word.length > 6 ? word.slice(0, -2) : word)

/** What is read of one text for its short words: an agent may write a book, and what it says stands at its start or its end. */
const READ = 20_000
const bounded = (text: string): string => (text.length <= READ ? text : `${text.slice(0, READ / 2)}\n${text.slice(-READ / 2)}`)
/** Its blanks as one each, word by word: a pattern would start anew at each of a thousand. */
const squeezed = (text: string): string => text.split(/\s/).filter(Boolean).join(' ')
const LINK = /!?\[([^\][\n]{0,300})\]\([^()\s]{0,2000}\)/g
/** An address, or a place on a disk or in git: never "and/or", "50/50" or a date. */
const PATH = String.raw`(?:https?:\/\/[^\s,()<>]+(?<![.,;:!?])|(?<![\w/])(?:~|\.{1,2})?\/[\w@.-]+(?:\/[\w@.-]+)*\/?|(?<![\w/])(?=[\w@./-]*[a-z])[\w@.-]+(?:\/[\w@.-]+){2,}|(?<![\w/])[\w@.-]+\/[\w@.-]+\.\w{1,5}\b|\b(?:feat|fix|chore|docs|release|refactor|test)\/[\w.-]+|\b[\w-]+\.(?:[cm]?[jt]sx?|py|md|json|ya?ml|sh|swift|dart|rs|go|css|html|txt|log|toml|c|h)\b)`
const ID = String.raw`(?:#\d+|\b\d{7,}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b)`
const CARRIES = '(?:pull requests?|PRs?|MRs?|issues?|commits?|messages?|comments?|runs?|jobs?|builds?|tickets?|branch(?:es)?|files?)'
const TO = '(?:in|on|at|from|for|of|via|see|with|by|to|as|under|through|since|after|until|before|into)'
/** Stands for one of these in a text while its sentence is mended: each is found once, so no text takes longer than its length. */
const HOLE = '\uE000'
// One way to read each gap, in a text with single blanks: two would be tried in turn at each of a thousand.
const HOLES = `${HOLE}(?:(?: ?[,/&]| and| to)? ?(?:${CARRIES} )?${HOLE})*`
const FOUND = new RegExp(`${PATH}|${ID}`, 'gi')
const IN_BRACKETS = new RegExp(String.raw`\s?\(\s*(?:${TO}\s+)?(?:${CARRIES}\s+)?${HOLES}\s*\)`, 'gi')
const CARRIED = new RegExp(String.raw`\s?\b${TO}\s+(?:(?:the|its|my|this|that)\s+)?(?:${CARRIES}:?\s+)?${HOLES}`, 'gi')
const NAMED = new RegExp(String.raw`\b(${CARRIES}):?\s+${HOLES}`, 'gi')
const SUBJECT = new RegExp(String.raw`(^|[.!?]\s+)${HOLES}(?=\s+\p{Ll})`, 'giu')
const LEFT = new RegExp(String.raw`\s?${HOLES}`, 'gi')
/** "My watch on #13122 is running" is "My watch is running": a number, or where a file is, goes with the words that only
 *  carry it. What it is stays where the sentence is about it: "PR #12 is merged" is "PR is merged". */
export function unnumbered(text: string): string {
  const bare = squeezed(text.replaceAll(HOLE, ' ').replace(LINK, '$1'))
  const left = squeezed(bare.replace(FOUND, HOLE).replace(IN_BRACKETS, '').replace(CARRIED, '').replace(NAMED, '$1').replace(SUBJECT, '$1It').replace(LEFT, ''))
    .replace(/ ([.,;:!?])/g, '$1').replace(/[,;:](?=[.!?])/g, '').replace(/\(\s?\)| [–—-](?= ?(?:[.!?]|$))/g, '').trim()
  // Nothing is left to say where it is: then the file's own name says it.
  return /\b(?:is|are|was|were|be|lives|see)[.!?]?$/i.test(left) ? bare.replace(new RegExp(PATH, 'gi'), (path) => path.split('/').filter(Boolean).at(-1) ?? path) : left
}

/** Openings with nothing in them, and what is too short to say something. */
const EMPTY = /^(?:(?:all )?(?:done|fixed|finished|understood|complete[d]?|good|great|perfect|sure|thanks?|thank you|ok(?:ay)?|yes|no|right|got it|will do|on it|noted|summary|changes|result|status|update|report|xong|rồi|vâng|dạ)\b[\s,.!:–—-]*)+$/iu
const says = (text: string): boolean => !EMPTY.test(text) && (text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) > 2
const MONTH = '(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)'
const DATED = new RegExp(String.raw`\b\d{1,2}:\d\d\b|\b\d{1,2}\.? ${MONTH}\b|\b${MONTH} \d{1,2}\b`, 'i')
const DATES = new RegExp(String.raw`\b\d{1,2}(?::\d\d)+\b|\b\d{1,2}\.? ${MONTH}\b|\b${MONTH} \d{1,2}\b|\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:at|on)\b`, 'gi')
/** "Gardener 4, 29 Dec, 11:41.": who it is and when, and nothing more. */
const isByline = (text: string): boolean => DATED.test(text) && (text.replace(DATES, ' ').match(/\p{L}+/gu)?.length ?? 0) < 3
/** All that is said in [text], a sentence each, with nothing that says nothing: at most [most]. */
export const saidIn = (text: string, most = 40): string[] => {
  const all = sentences(text).map((one) => unnumbered(one.slice(0, 2_000))).filter((one) => one && !isByline(one))
  const telling = all.filter((one) => one.endsWith('?') || says(one))
  return (telling.length ? telling : all.slice(0, 1)).slice(0, most).map((one) => ended(short(one)))
}
/** What an agent came to say: its last question, else the first sentence of it that says something. */
export function pointOf(text: string): string {
  const all = saidIn(text, Infinity)
  return all.findLast((one) => one.endsWith('?')) ?? all[0] ?? ''
}
/** Of what was [said] the sentence nearest to [question], the later of two; undefined when none shares a word with it. */
export function nearest(said: string[], question: string): string | undefined {
  const words = telling(question)
  let best: { one: string; held: number } | undefined
  for (const one of said) {
    const low = one.toLowerCase(), held = words.filter((word) => has(low, word)).length + (one.endsWith('?') ? 0.5 : 0)
    if (held >= 1 && held >= (best?.held ?? 0)) best = { one, held }
  }
  return best?.one
}
/** The last thing said in a thought, which is what it came to. */
export const lastOf = (text: string): string => short(sentences(text).at(-1) ?? '')

const DOES: Record<string, string> = { has: 'have', is: 'are', was: 'were', wants: 'want', needs: 'need', does: 'do', said: 'said', knows: 'know', asked: 'asked', wrote: 'wrote' }
const PERSON = String.raw`\bthe (?:person|owner|user)`
/** Whom else "they" may be: then nobody can tell, and the sentence stays as it is. */
const OTHERS = /\b(?:agents|people|users|customers|others|teams|both|two|three|tests|pages|files|jobs|looks)\b/i
/** "Only the person can weigh it" is "Only you can weigh it": all of a sentence or none of it. [they]: in the words of Chief's
 *  own code "they" is the person. */
function toYou(text: string, they: boolean): string {
  return text.split(/(?<=[.!?])\s+/).map((one) => {
    const isAbout = new RegExp(`${PERSON}\\b`, 'i').test(one), isTheirs = /\b(?:they|them|their|theirs|themselves)\b/i.test(one)
    if (!isAbout && !they) return one
    if (isAbout && isTheirs && !they && OTHERS.test(one)) return one
    const you = one.replace(new RegExp(`${PERSON}['’]s\\b(?=\\s+(?:to|alone)\\b|\\s*[.,;:!?)]|$)`, 'gi'), 'yours').replace(new RegExp(`${PERSON}['’]s\\b`, 'gi'), 'your')
      .replace(new RegExp(`${PERSON}\\b(?:( (?:already|now|also|only|never))?\\s+(has|is|was|wants|needs|does|knows)\\b)?`, 'gi'), (_, between: string | undefined, does: string | undefined) => `you${between ?? ''}${does ? ` ${DOES[does.toLowerCase()]}` : ''}`)
      .replace(/\bthemselves\b/gi, 'yourself').replace(/\btheirs\b/gi, 'yours').replace(/\btheir\b/gi, 'your').replace(/\bthe[ym]\b/gi, 'you')
    return you.replace(/^([“"‘(]*)(\p{Ll})/u, (_, before: string, letter: string) => before + letter.toUpperCase())
  }).join(' ').replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())
}
/** With a full stop where nothing ends it. */
export const ended = (text: string): string => (/[.!?…:]["”’)]*$|^$/u.test(text) ? text : `${text}.`)
/** [question]: what a decision's id stands for. */
export function plain(text: string, { question = () => undefined, they = false }: { question?: (id: string) => string | undefined; they?: boolean } = {}): string {
  const bare = unnumbered(text.slice(0, 2_000).replace(/<\/?\s*say\s*>/gi, ' ').replace(/\bd\d+(?:-[a-z0-9]{3})?\b(?::\s*)?/g, (id) => { const said = question(id.replace(/:\s*$/, '')); return said ? `“${said}” ` : 'another question ' }))
  return ended(short(toYou(bare.trim(), they)))
}

/** The lines of a project on Chief's page, without their bullets and times. */
export const noteLines = (text: string): string[] => bounded(text).split('\n').map((line) => unnumbered(squeezed(line.slice(0, 600)).replace(/^\s*[-*•]\s*/, '').replace(/^\d{1,2}:\d\d\s+/, '').replace(/\s*\((?:\d{1,2} \p{L}+ )?\d{1,2}:\d\d\)\s*\.?\s*$/u, ''))).filter(Boolean)

/** The model's words to itself, which tell nobody anything: "One line, no tool." */
const ITSELF = /\b(?:no tools?|tool calls?|call(?:ing)? (?:the |a |no )?(?:tool|write_page|open_decision|close_decision|set_outcome)|write_page|open_decision|close_decision|set_outcome|one line|sum up|summari[sz]e|(?:writ|updat|chang|keep)\w* the page|nothing (?:to (?:do|add|write|call)|more)|stop here|i (?:should|must|need to|will|can|have to)|let me|the (?:program|user)|noted\.?$|ok(?:ay)?\.?$|done\.?$|written\.?$)\b/iu
/** What a turn of Think wrote at its end of each agent, a line for one: `Site: the page is live`. */
export const madeOf = (text: string): string[] => bounded(text).split('\n').map((line) => squeezed(line.slice(0, 600)).replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*{1,2}|`/g, '').trim())
  .filter((line) => /^[^:]{2,60}(?::| [–—-]) \S/u.test(line) && !ITSELF.test(line)).slice(0, 12).map((line) => short(line, 300))
