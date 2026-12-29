/** What Chief's parts write of themselves, as the person reads it: no ids, no message numbers, no names of parts. */
const MOST = 400

const sentences = (text: string): string[] => text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/^\s*\|.*\|\s*$/gm, ' ').split(/\n+/)
  .flatMap((line) => line.replace(/^\s*(?:[-*•>]|\d+[.)]|#{1,6})\s+/, '').replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, '').match(/[^.!?…]+(?:[.!?…]+(?=\s|$|["”’)])["”’)]*|[.!?…](?=\S)[^.!?…]*)*[.!?…]*["”’)]*/gu) ?? [])
  .map((one) => one.replace(/\s+/g, ' ').trim()).filter((one) => /\p{L}/u.test(one))
export const short = (text: string, most = MOST): string => { const one = text.replace(/\s+/g, ' ').trim(); return one.length <= most ? one : `${one.slice(0, most - 1).replace(/\s+\S*$/, '')}…` }

const LINK = /!?\[([^\]\n]*)\]\([^)\s]*\)/g
/** An address, or a place on a disk or in git: never "and/or", "50/50" or a date. */
const PATH = String.raw`(?:https?:\/\/\S+[^\s.,;:!?)]|(?<![\w/])(?:~|\.{1,2})?\/[\w@.-]+(?:\/[\w@.-]+)*\/?|(?<![\w/])(?=[\w@./-]*[a-z])[\w@.-]+(?:\/[\w@.-]+){2,}|(?<![\w/])[\w@.-]+\/[\w@.-]+\.\w{1,5}\b|\b(?:feat|fix|chore|docs|release|refactor|test)\/[\w.-]+|\b[\w-]+\.(?:[cm]?[jt]sx?|py|md|json|ya?ml|sh|swift|dart|rs|go|css|html|txt|log|toml|c|h)\b)`
const ID = String.raw`(?:#\d+|\b\d{7,}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b)`
const CARRIES = '(?:pull requests?|PRs?|MRs?|issues?|commits?|messages?|comments?|runs?|jobs?|builds?|tickets?|branch(?:es)?|files?)'
const TO = '(?:in|on|at|from|for|of|via|see|with|by|to|as|under|through|since|after|until|before|into)'
const MANY = String.raw`(?:\s*(?:,|and|&|\/|to)\s*(?:${CARRIES}\s+)?`
/** "My watch on #13122 is running" is "My watch is running": a number, or where a file is, goes with the words that only
 *  carry it. What it is stays where the sentence is about it: "PR #12 is merged" is "PR is merged". */
export function unnumbered(text: string): string {
  let bare = text.replace(LINK, '$1')
  for (const it of [ID, PATH]) {
    const many = `${it}${MANY}${it})*`
    bare = bare.replace(new RegExp(String.raw`\s*\(\s*(?:${TO}\s+)?(?:${CARRIES}\s+)?${many}\s*\)`, 'gi'), '')
      .replace(new RegExp(String.raw`\s*\b${TO}\s+(?:(?:the|its|my|this|that)\s+)?(?:${CARRIES}:?\s+)?${many}`, 'gi'), '')
      .replace(new RegExp(String.raw`\b(${CARRIES}):?\s+${many}`, 'gi'), '$1')
      .replace(new RegExp(String.raw`(^|[.!?]\s+)${many}(?=\s+\p{Ll})`, 'giu'), '$1It')
      .replace(new RegExp(String.raw`\s*${many}`, 'gi'), '')
  }
  const left = bare.replace(/\s+([.,;:!?])/g, '$1').replace(/([,;:])(?=[.!?])/g, '').replace(/\(\s*\)|\s+[–—-]+\s*(?=[.!?]|$)/g, '').replace(/\s+/g, ' ').trim()
  // Nothing is left to say where it is: then the file's own name says it.
  return /\b(?:is|are|was|were|be|lives|see)[.!?]?$/i.test(left) ? text.replace(LINK, '$1').replace(new RegExp(PATH, 'gi'), (path) => path.split('/').filter(Boolean).at(-1) ?? path).replace(/\s+/g, ' ').trim() : left
}

/** Openings with nothing in them, and what is too short to say something. */
const EMPTY = /^(?:(?:all )?(?:done|fixed|finished|understood|complete[d]?|good|great|perfect|sure|thanks?|thank you|ok(?:ay)?|yes|no|right|got it|will do|on it|noted|summary|changes|result|status|update|report|xong|rồi|vâng|dạ)\b[\s,.!:–—-]*)+$/iu
const says = (text: string): boolean => !EMPTY.test(text) && (text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) > 2
/** What an agent came to say: its last question, else the first sentence of it that says something. */
export function pointOf(text: string): string {
  const all = sentences(text.replace(LINK, '$1')).map(unnumbered).filter(Boolean)
  return ended(short(all.findLast((one) => one.endsWith('?')) ?? all.find(says) ?? all[0] ?? ''))
}
/** The last thing said in a thought, which is what it came to. */
export const lastOf = (text: string): string => short(sentences(text).at(-1) ?? '')

const DOES: Record<string, string> = { has: 'have', is: 'are', was: 'were', wants: 'want', needs: 'need', does: 'do', said: 'said', knows: 'know', asked: 'asked', wrote: 'wrote' }
/** "Only the person can weigh it" is "Only you can weigh it". [they]: in the words of Chief's own code "they" is the person. */
function toYou(text: string, they: boolean): string {
  const you = text.replace(/\bthe (?:person|owner|user)['’]s\b(?=\s+(?:to|alone)\b|\s*[.,;:!?)]|$)/gi, 'yours').replace(/\bthe (?:person|owner|user)['’]s\b/gi, 'your')
    .replace(/\bthe (?:person|owner|user)\b(?:( (?:already|now|also|only|never))?\s+(has|is|was|wants|needs|does|knows)\b)?/gi, (_, between: string | undefined, does: string | undefined) => `you${between ?? ''}${does ? ` ${DOES[does.toLowerCase()]}` : ''}`)
  const all = !they ? you : you.replace(/\btheirs\b/gi, 'yours').replace(/\btheir\b/gi, 'your').replace(/\bthey\b/gi, 'you').replace(/\bthem\b/gi, 'you')
  return all.replace(/(^|[.!?]\s+)([a-z])/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
}
/** With a full stop where nothing ends it. */
export const ended = (text: string): string => (/[.!?…:]["”’)]*$|^$/u.test(text) ? text : `${text}.`)
/** [question]: what a decision's id stands for. */
export function plain(text: string, { question = () => undefined, they = false }: { question?: (id: string) => string | undefined; they?: boolean } = {}): string {
  const bare = unnumbered(text.replace(/<\/?\s*say\s*>/gi, ' ').replace(/\bd\d+(?:-[a-z0-9]{3})?\b(?::\s*)?/g, (id) => { const said = question(id.replace(/:\s*$/, '')); return said ? `“${said}” ` : 'another question ' }))
  return ended(short(toYou(bare.trim(), they)))
}

/** The lines of a project on Chief's page, without their bullets and times. */
export const noteLines = (text: string): string[] => text.split('\n').map((line) => unnumbered(line.replace(/^\s*[-*•]\s*/, '').replace(/^\d{1,2}:\d\d\s+/, '').replace(/\s*\((?:\d{1,2} \p{L}+ )?\d{1,2}:\d\d\)\s*\.?\s*$/u, ''))).filter(Boolean)

/** The model's words to itself, which tell nobody anything: "One line, no tool." */
const ITSELF = /\b(?:no tools?|tool calls?|call(?:ing)? (?:the |a |no )?(?:tool|write_page|open_decision|close_decision|set_outcome)|write_page|open_decision|close_decision|set_outcome|one line|sum up|summari[sz]e|(?:writ|updat|chang|keep)\w* the page|nothing (?:to (?:do|add|write|call)|more)|stop here|i (?:should|must|need to|will|can|have to)|let me|the (?:program|user)|noted\.?$|ok(?:ay)?\.?$|done\.?$|written\.?$)\b/iu
/** What a turn of Think wrote at its end of each agent, a line for one: `Site: the page is live`. */
export const madeOf = (text: string): string[] => text.split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*{1,2}|`/g, '').trim())
  .filter((line) => /^[^:]{2,60}(?::| [–—-]) \S/u.test(line) && !ITSELF.test(line)).slice(0, 12).map((line) => short(line, 300))
