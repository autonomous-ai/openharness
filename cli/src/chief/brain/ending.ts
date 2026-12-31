/**
 * What ends a whole project does not go on one sentence. One, said to a question with other options, was sent while the model still
 * asked which of two things they meant, and all they heard was "Sent!". It is said back first, and goes with their yes.
 *
 * No pattern of a whole sentence holds every way to say it. Two lists do, in any order: a word that does away with something, and
 * a word for all of it that no thing of its own follows ("the project page"). One question too many costs a second.
 */
import type { Decision } from '../types.js'
import { clauses, content, isAbout, isQuestion, isYes, plain, saysWhen, tellsOf, type Choice, type Tongue } from './heard.js'
import { yesOrNoIn } from './other.js'
import { tellSaid } from './speech.js'
import { led } from './words.js'

const has = (words: string, flags = 'u'): RegExp => new RegExp(`(?<=^| )(?:${words})(?= |$)`, flags)
const BETWEEN = '(?: \\S+){0,4}'
/** These leave nothing of it. */
const DESTROYS = `delet(?:e|ed|ing)|remov(?:e|ed|ing)|eras(?:e|ed|ing)|wip(?:e|ed|ing)|purge|destroy(?:ed)?|discard|scrap(?:ped)?|trash|nuke|drop(?:ped)?|format|reset|empty|clear|unpublish|overwrite|get rid of|(?:turn|switch) off|(?:turn|switch)${BETWEEN} off|(?:take|tear|burn|shut|bring|pull)${BETWEEN} (?:down|offline)|(?:throw|toss)${BETWEEN} (?:out|away)|xoá|xóa|dẹp|phá|huỷ|hủy|gỡ|dọn`
const VERBS = `${DESTROYS}|ditch|dump|axe|bin|kill(?:ed)?|cancel(?:l?ed|l?ing)?|terminate|abandon|abort|quit|end|stop|halt|cease|close|undo|revert|reverse|archive|disable|uninstall|discontinue|forget|give up|start (?:over|again)|walk away|roll${BETWEEN} back|call${BETWEEN} off|let${BETWEEN} (?:go|die)|wind${BETWEEN} down`
  + '|bỏ|dừng|ngưng|ngừng|đóng|tắt|nghỉ|chấm dứt|khai tử'
/** And what says by itself that it is over. */
const OVER = 'no more|no longer|any ?more|(?:done|finished|through) with|dead|không (?:làm|cần|muốn|theo)(?: \\S+)*? nữa'
const NOT = /(?:^| )(?:don t|do not|doesn t|didn t|won t|will not|wouldn t|can t|cannot|shouldn t|(?<!why )not|never|without|no need to|instead of|rather than|avoid|đừng|không|chưa|chớ|khỏi|khoan)(?: \S+){0,4} $/u
/** With these alone, "kill it" means all of it. */
const GRAVE = `(?:kill|nuke|end|erase|wipe|destroy|scrap|delete|trash|terminate|abort|abandon|cancel|stop) (?:it|this|that|them)|(?:shut|burn|tear|take|call) (?:it|this|that) (?:down|off|offline)|start over|(?:dẹp|xoá|xóa|huỷ|hủy|nghỉ|khai tử)(?: (?:nó|cái này|cái đó|tiệm|luôn|đi|hẳn|cho rồi))+`

const AFTER = 'and|or|but|except|because|cause|so|since|if|when|once|then|now|today|tonight|tomorrow|for|until|till|after|before|please|down|off|out|away|back|go|again|any ?more|altogether|completely|entirely|totally|it|i|we|you|they|is|was|are|has|should|must|at|right|immediately|too|also|instead|already|thanks|thank|this|next'
  + '|đi|luôn|này|đó|kia|ấy|nhé|nha|lại|thôi|hẳn|cho|giùm|giúp|anh|em|chị|ạ|ngay|vì|để|rồi|và|nữa|nghỉ|là|mai|ngày|hôm|tối|bây|giờ|hết|sạch'
const ends = `(?= (?:${AFTER})(?: |$)|$)`, DET = '(?:(?:the|this|that|my|our|your|whole|entire|cả|cái|con|toàn bộ) )*'
const PLACE = 'production|(?:main|master) branch|repo|repository|repositories|database|databases|db|codebase|disk|drive|site|website|app|server|company|business|kho mã|cơ sở dữ liệu|trang web|ứng dụng|máy chủ'
/** All of it, whatever does away with it. "Of the project", "from the site" is where a thing is. */
const ALL = new RegExp(`(?<=^| )(?:(?<!(?:^| )(?:of|from|in|for|to|at) ${DET})(?:projects?|dự án)(?:${ends}|(?= (?:with|in|on|by|about|that|which)(?: |$)))|(?<=(?:rid|go|all) of ${DET})projects?${ends}|(?:whole|entire) (?:thing|idea|lot|plan|work|project|product|shop|store|@|${PLACE})${ends}|everything${ends}|(?:it|this|that) all${ends}|all of (?:it|this|that)${ends}`
  + `|all (?:of )?(?:(?:the|my|our|your|this) )?(?:work|files|data|code|content|progress|projects|repos)(?: on (?:it|this|that))?${ends}|(?:it|this|that)(?: \\S+){0,2} (?:completely|entirely|altogether|totally|for good|forever|once and for all)|from scratch|plug|ship|(?:hết|sạch|toàn bộ|tất cả)(?: (?:mọi thứ|mọi việc|tất cả|file|files|dữ liệu|code|việc))?${ends}|mọi (?:thứ|việc)${ends})`, 'u')
/** A place that holds it all, where the word leaves nothing of it: "stop the server" is no such thing, nor "the old site". */
const PLACES = new RegExp(`(?<=^| )(?:from the (?:internet|web)|(?<!(?:^| )(?:of|from|in|for|to|at|on) ${DET})(?<!(?:^| )(?:old|older|new|second|first|third|last|next|other|test|staging|demo|sample|draft|temp|temporary|unused|empty|copy|backup) )(?:${PLACE}))${ends}`, 'u')
/** One of either list, in any form. */
const SOME = has(`everything|whole|entire|(?:it|this|that)(?: \\S+)? all|all (?:of )?(?:it|this|that|the|my|our)|projects?|dự án|${PLACE}|hết|sạch|toàn bộ|tất cả|mọi (?:thứ|việc)|${VERBS}`)
/** "Drop everything and look at the login" ends nothing. */
const IDIOM = has('(?:drop|stop) everything and \\S+')

/** What does away with something in [text], and is not told not to. */
const away = (text: string, words: string): boolean => [...text.matchAll(has(words, 'gu'))].some((one) => !NOT.test(text.slice(0, one.index)))
const endsOf = (one: string, names: string[]): Ending | undefined => {
  // An agent's name is one word here: "tell Site to stop" speaks of no site, and "delete Site" of all of it.
  const text = names.map(plain).filter(Boolean).sort((a, b) => b.length - a.length).reduce((all, name) => ` ${all} `.replaceAll(` ${name} `, ' @ ').trim(), plain(one))
  if (IDIOM.test(text)) return undefined
  if ((ALL.test(text) && (away(text, VERBS) || has(OVER).test(text))) || (PLACES.test(text) && away(text, DESTROYS)) || away(text, `(?:${DESTROYS}|kill|cancel) (?:(?:the|my|our) )?@${ends}`)) return 'all'
  return away(text, GRAVE) || (has(OVER).test(text) && has('it|this|that|không làm nữa').test(text)) ? 'it' : undefined
}
/** 'it': by a word for it alone, which is all of it where nothing was asked that could go. */
export type Ending = 'all' | 'it'
/** "Can you cancel the project?" is an order put politely. */
const POLITE = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no'])}(?:can|could|will|would) you `, 'u')
/** Whether [words] end a whole project. Not "should we?", nor "don't". [names]: the agents they name, as they were heard. */
export function endingIn(words: string, names: string[] = []): Ending | undefined {
  const all = clauses(words).filter((one) => !isQuestion(one) || POLITE.test(plain(one))).flatMap((one) => [endsOf(one, names),
    // An agent called "main" or "production" stands in "delete the main branch" as well: that had gone out unasked, with its name taken out.
    endsOf(one, names.filter((name) => plain(name).includes(' ')))])
  return all.includes('all') ? 'all' : all.includes('it') ? 'it' : undefined
}

type Asked = Pick<Decision, 'question' | 'spoken' | 'options'>
const asksOf = (d: Asked): string[] => `${d.question} ${d.spoken}`.split(/(?<=[.!?])\s+|,\s+/)
/** The options that end all of it: by their own words, or "cancel it" to a question about the project. */
const ending = (d: Asked): number[] => {
  const isOfAll = has(`projects?|dự án|everything|${PLACE}`).test(plain(asksOf(d).join(' ')))
  return d.options.flatMap((option, index) => clauses(option).some((one) => endsOf(one, []) === 'all' || (isOfAll && away(plain(one), VERBS))) ? [index] : [])
}
/** "Sure, delete it all" to "Delete the old photos?" is a yes to all of those, and names nothing larger. */
const isAllOfIt = (words: string, d: Asked): boolean => {
  const verb = isYes(yesOrNoIn(words) ?? '') ? /(?<=^| )(\S+) (?:(?:it|this|that|them) all|all of (?:it|this|that|them)|hết|sạch)(?= |$)/u.exec(plain(words))?.[1] : undefined
  return verb !== undefined && new RegExp(`^(?:${VERBS})$`, 'u').test(verb) && ` ${plain(asksOf(d).join(' '))} `.includes(` ${verb} `) && !has(`everything|whole|entire|projects?|dự án|mọi|tất cả|toàn bộ|${PLACE}`).test(plain(words))
}
/** [words] end all of it, and the question before them ([d]) was not about just that. */
export function endsUnasked(words: string, d: Asked | undefined, names: string[] = []): boolean {
  const how = endingIn(words, names)
  if (!d) return how === 'all'
  if (how === 'all' && isAllOfIt(words, d)) return false
  if (how === 'all') return !ending(d).length && !asksOf(d).some((one) => endsOf(one, []) === 'all')
  const doesAway = [...asksOf(d), ...d.options].some((one) => has(`${VERBS}|${OVER}`).test(plain(one)))
  if (how) return !doesAway
  // No list has every word. Where they do not speak of what was asked, nor begin with a yes to it, a word that does away with something is
  // enough, or one for all of it with nothing beside it. "She owns all of the menus" was asked back as the end of a project (2026-12-29).
  const ends = (one: string): boolean => !saysWhen(one) && (away(plain(one), VERBS) || (SOME.test(plain(one)) && !moreIn(one, names) && !tellsOf(one)))
  return !isYes(yesOrNoIn(words) ?? '') && !isAbout(words, `${d.question} ${d.options.join(' ')}`) && clauses(words).some((one) => !isQuestion(one) && ends(one)) && (!doesAway || moreIn(words, names))
}
/** The option that they are, however they put it: "scrap the whole thing" is "Cancel the project". With more in them they are more. */
export function endsBy(d: Asked & Pick<Decision, 'yes'>, words: string, names: string[] = []): Choice | undefined {
  if (endingIn(words, names) !== 'all' || endsUnasked(words, d, names) || moreIn(words, names)) return undefined
  const all = ending(d), option = all.length === 1 ? all[0] : all.length ? undefined : d.yes
  return option === undefined ? undefined : { option, sure: true }
}
/** What else they say: when, or why. */
const moreIn = (words: string, names: string[]): boolean => content([has(VERBS, 'gu'), new RegExp(ALL, 'gu'), new RegExp(PLACES, 'gu'), has(['whole', 'entire', ...names.map(plain)].filter(Boolean).join('|'), 'gu')].reduce((text, one) => text.replace(one, ' ').replace(/ +/g, ' '), plain(words))).length > 0

const PROJECT = new RegExp(`(?<=^| )(cancel|stop|kill|end|terminate|scrap|drop|abandon|delete|remove|erase|wipe|destroy|trash|ditch|archive|close|abort|get rid of|huỷ|hủy|bỏ|dừng|ngưng|ngừng|xoá|xóa|dẹp|đóng)(?: (?:luôn|hết|hẳn))* ${DET}(?:\\S+ ){0,3}?(?:project|dự án)(?= |$)`, 'u')
/** Said back, as a question that their yes answers: "Scrap the whole garden project?", or their own words. */
export function endSaid(words: string, who: string, tongue: Tongue, names: string[] = []): string {
  const verb = PROJECT.exec(plain(words))?.[1], name = who.replace(/ project$/i, '')
  // "The other garden" is no name to put before "project".
  if (!verb || /^(?:the|number) /i.test(name) || moreIn(words, [...names, name])) return tellSaid(who, words, tongue)
  const begun = verb.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
  return `[curious] ${tongue === 'vi' ? `${begun} cả dự án ${name}, đúng không` : `${begun} the whole ${name} project`}?`
}
