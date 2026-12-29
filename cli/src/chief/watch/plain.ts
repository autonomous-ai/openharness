/** What Chief's parts write of themselves, as the person reads it: no ids, no message numbers, no names of parts. */
const MOST = 400

const sentences = (text: string): string[] => text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/^\s*\|.*\|\s*$/gm, ' ').split(/\n+/)
  .flatMap((line) => line.replace(/^\s*(?:[-*•>]|\d+[.)]|#{1,6})\s+/, '').replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, '').match(/[^.!?…]+(?:[.!?…]+(?=\s|$|["”’)])["”’)]*|[.!?…](?=\S)[^.!?…]*)*[.!?…]*["”’)]*/gu) ?? [])
  .map((one) => one.replace(/\s+/g, ' ').trim()).filter((one) => /\p{L}/u.test(one))
export const short = (text: string, most = MOST): string => { const one = text.replace(/\s+/g, ' ').trim(); return one.length <= most ? one : `${one.slice(0, most - 1).replace(/\s+\S*$/, '')}…` }

/** What an agent came to say: its last question, else its last sentence. */
export function pointOf(text: string): string {
  const all = sentences(text)
  return short(all.findLast((one) => one.endsWith('?')) ?? all.at(-1) ?? '')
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
  const bare = text.replace(/<\/?\s*say\s*>/gi, ' ').replace(/\bd\d+(?:-[a-z0-9]{3})?\b(?::\s*)?/g, (id) => { const said = question(id.replace(/:\s*$/, '')); return said ? `“${said}” ` : 'another question ' })
    .replace(/\s*(?:\(#\d+\)|#\d+)/g, '').replace(/\s+([.,;:!?])/g, '$1')
  return ended(short(toYou(bare.trim(), they)))
}
