/**
 * What cannot be taken back: what deletes, pays, publishes, writes to people outside or gives access. It needs a second, fresh yes, and is never asked of
 * two agents at once. It goes by the effect that is told, and inspects no command: an ordinary merge or push is none, and one that is said to go live is.
 */
import type { Decision } from '../types.js'
import { NO_OPTION, plain } from './heard.js'

export type Lasting = 'delete' | 'pay' | 'publish' | 'write' | 'access'

const THINGS = '(?:photos?|pictures?|images?|videos|files?|folders?|data|database|tables|records?|recordings?|history|backups?|accounts?|users?|customers?|messages?|mails?|emails?|drafts?|notes|documents?|posts?|pages?|sites?|website|branch(?:es)?|logs?|repo|repository|orders|everything|all of (?:it|them)|signs?|disk|drive|trash|bin)'
/** A part of a page, or of the code: that is an ordinary change. */
const OF_THINGS = `(?: (?!(?:from|in|on|for|off) )\\S+){0,4}? ${THINGS}(?! (?:numbers?|titles?|names?|headers?|footers?|buttons?|links?|icons?|colou?rs?|from the (?:page|menu|list|screen|header|footer|home page)|in the (?:page|menu|header|footer)))`
const SMALL = '(?! (?:(?:the|a|an|this|that|all|any|extra|unused|empty|last|first|old|double|blank) )*(?:spaces?|whitespace|imports?|commas?|typos?|lines?|words?|sentences?|paragraphs?|cache|caches|semicolons?|variables?|functions?|class|classes|buttons?|rows?|columns?|icons?|tests?)(?:$| (?:from|in|on|at|of|and|here|there)(?: |$)))'
const PEOPLE = '(?:customers?|clients?|users?|subscribers?|guests?|visitors?|members?|drivers?|neighbou?rs?|parents?|everyone|everybody|people|(?:the )?(?:press|public|plumber|landlord|bank|supplier|suppliers|list))(?! (?:guide|page|list|table|names?|icons?|count))'
const LETTER = '(?:letters?|e ?mails?|mails?|newsletters?|invitations?|invites?|sms|offers?|invoices?|quotes?|contracts?|surveys?|reply|replies|reminders? to)'
const THING = '(?: \\S+){1,5}?', WEB = '(?:youtube|linkedin|twitter|facebook|instagram|tiktok|reddit|x|the (?:web ?site|web|internet|blog|shop))', LATER = '(?: (?:today|tonight|now|tomorrow|soon|then|at|on|this|next|as)(?= )| (?:today|tonight|now|tomorrow|soon|then)$|$)'
/** How each is asked for. The first of a pair is a verb wherever it stands, but behind "the" and the like; the second only at the head of its clause. */
const ASKED: Array<[Lasting, string, string]> = [
  ['access', `give${THING} (?:access|permissions?|rights)|grant|(?:gets?|have) access|make${THING} (?:an )?(?:admin|owner)|add \\S+(?: \\S+)? (?:as (?:an? )?(?:admin|owner|member|editor)|to (?:the|our|my) (?:repo|repository|team|org|organi[sz]ation|group|project|workspace|account))|cấp quyền`,
    `(?:get|allow)${THING} (?:access|permissions?|rights)|(?:give|send|tell|share)${THING} (?:the|a|its|their|our) (?:\\S+ )?(?:password|key|login)|share (?:the|a|my|our|this) link|share${THING} with|let (?!s |us |me |it |them )\\S+ in|approve (?:the|his|her|their|this) (?:access )?request|cho${THING} (?:quyền|vào xem)|chia sẻ`],
  ['delete', `(?:delete|erase|wipe|purge|destroy|overwrite)s?${SMALL}|uninstall|(?:remove|drop|clear(?: out)?|reset|discard|throw away|clean out|empty)s?${OF_THINGS}|drop (?:the|that|this) (?:\\S+ )?table|get rid of${SMALL}|cancel(?: \\S+){0,3}? (?:subscription|order|account|booking|plan|membership|reservation|contract)|close(?: \\S+){0,3}? accounts?|take down${THING}|take${THING} (?:down|offline)|force push|(?:xoá|xóa)|(?:huỷ|hủy)(?: \\S+){0,2}? (?:đơn|đăng ký|gói|tài khoản|hợp đồng)|gỡ(?: \\S+){0,4}? xuống`, ''],
  ['pay', `pays?(?! (?:attention|heed|off|homage))|buy|donate|(?:make|send|approve|confirm) (?:the|a|this|that|their|his|her) (?:\\S+ )?(?:payment|purchase)|(?:place|confirm|approve) (?:the|an|this|that|our) (?:\\S+ )?order|put${THING} on (?:the|my|our) (?:\\S+ )?card|sign(?: (?:me|us))? up for|upgrade${THING} to (?:pro|plus|premium|max|the \\S+ plan|a paid)|top up|(?:wire|transfer)(?: \\S+){0,3}? (?:money|dollars|euros|\\$\\S*|\\d\\S*)|settle (?:the|his|her|their|our) (?:\\S+ )?(?:bill|invoice)|issue (?:a|the) refund|mua|trả tiền|thanh toán|đặt mua|chuyển tiền|gia hạn|hoàn tiền`,
    `purchase|refund|subscribe|renew(?! (?:the |its )?(?:look|design|page|cache|token))|order (?:it|them|a|an|the|another|one|two|three|four|five|ten|more|new|\\d+)(?!(?: \\S+){0,4} (?:by|as|from|alphabetically|in)(?: |$))(?! (?:rows?|columns?|list|items|names|tabs|menu)(?: |$))|rent (?:a|an|the)|book (?:(?:a|an|the|two|three|\\d+) |flights?|tickets?|rooms?|hotels?)|spend (?:\\$|\\d|\\S+ (?:dollars|euros)|\\S+ hundred|the money|money)|charge (?:the|their|his|her|my|our)`],
  ['write', `reply to|(?:send|write|post)${THING} to (?:(?:all|the|our|my|every) )*${PEOPLE}|let (?:(?:all|the|our|my) )*${PEOPLE} know|e ?mail (?:(?:all|the|our|my|to) )*${PEOPLE}|invite`,
    `(?:send|write|talk|speak) to ${PEOPLE}|send(?: (?:all|the|our|my|a|an))* ${PEOPLE}(?= )|send(?! me )(?: \\S+){0,3}? ${LETTER}|(?:e ?mail|text|notify|write|message|answer|call|phone|ring|tell|contact)(?: (?:all|the|our|my|to))* (?:${PEOPLE}|\\S+ customers?)|(?:gửi|viết|nhắn)(?: \\S+){0,4}? (?:thư|mail|email|tin|khách|khách hàng|mọi người)|mời`],
  ['publish', `publish(?:es)?|(?:put|push|set|bring|take|get|make)${THING} (?:live|online)|push${THING} to prod(?:uction)?|(?:put|upload|share|post)${THING} (?:on|to) ${WEB}|make${THING} public|open${THING} to (?:the )?(?:public|everyone|everybody|customers|all)|(?:send|submit|upload)${THING} to the (?:\\S+ )?store|cut (?:the|a) (?:new )?release|turn${THING} on for (?:everyone|everybody|all|the|our) ?|(?:go ahead with|approve|confirm|start) the (?:release|launch|deploy|publishing)(?! (?:branch|build|notes|tests?|script))|(?:do|does|shall|should|will|can|to) (?:the |it |we |this |that )?(?:\\S+ )?go (?:out${LATER}|live|public)|phát hành|công bố|đưa(?: \\S+){0,4}? lên mạng`,
    `(?:run|allow|do|try) (?:the |a )?(?:npm )?(?:publish|deploy|release|launch)(?! (?:branch|build|notes|tests?|script|check))|(?:deploy|release|ship)s?(?! (?:the |a )?(?:lock|branch|build|notes|candidate|memory|tests?|script|key)(?: |$))|launch(?! (?:the |a )?(?:simulator|emulator|browser|tests?|app locally)(?: |$))|announce|tweet|post(?! office)|roll(?: \\S+){0,3}? out|go live|go public|live (?:today|tonight|now|tomorrow|on|at|before|after|this)|đăng(?! nhập| ký)|triển khai`],
]
const BEFORE = '(?:please|just|now|also|then|and|or|but|so|yes|no|ok|okay|go ahead and|let s|to|i|we|you|shall|should|can|could|may|will|would|must|want|if|first|finally|really|\\S+ly|vậy|thì|rồi|luôn|đi|hãy|cứ|em|anh|mình|có|nhưng|bảo \\S+|nhờ \\S+|kêu \\S+)'
/** What "it" is, where another sentence names it: "the letter is ready. Send it?" */
const ITS: Array<[Lasting, RegExp, RegExp]> = [
  ['write', /(?:^| )send (?:it|them|these|this)(?= (?:now|today|tonight|tomorrow|as|or|off|out|then|on)(?: |$)|$)/u, new RegExp(`(?:^| )${LETTER}(?= |$)`, 'u')],
  ['delete', /(?:^| )(?:remove|clear|drop|discard|reset) (?:it|them|these|all of (?:it|them))(?= |$)/u, new RegExp(`(?:^| )${THINGS}(?= |$)`, 'u')],
]
/** Nobody outside sees it there. */
const TRIAL = /(?:^| )(?:staging|(?:test|dev|local|trial) (?:server|site|machine|phone|copy|shop)|localhost|sandbox|preview)(?= |$)/u
const DONE = '(?:deleted|erased|wiped|purged|destroyed|overwritten|removed(?! from the (?:page|menu|list|screen))|cancelled|canceled|uninstalled|paid|bought|published|deployed|released|launched|announced|posted|shipped)'
const EFFECT: Record<string, Lasting> = { paid: 'pay', bought: 'pay', published: 'publish', deployed: 'publish', released: 'publish', launched: 'publish', announced: 'publish', posted: 'publish', shipped: 'publish' }
const NOUNS = '(?:the|a|an|my|our|your|their|its|his|her|no|of|in|with|by|is|was|are|were|old|new|next|last|auto|self)'
const ways = ASKED.flatMap(([is, anywhere, first]): Array<[Lasting, RegExp]> => [
  [is, new RegExp(`(?:^|(?<!(?:^| )${NOUNS}) )(?:${anywhere})(?= |$)`, 'u')],
  ...(first ? [[is, new RegExp(`(?:^(?:${BEFORE} )*|(?:^| )(?:to|please|and|then|or|also|but|shall i|shall we|should i|should we|can i|can we|may i|i ll|we ll|rồi|và|(?:have|let|ask|tell) \\S+(?: to)?) )(?:${first})(?= |$)`, 'u')] as [Lasting, RegExp]] : []),
])
/** "It goes live at noon", "should they be deleted": told of the thing. */
const BECOMES = new RegExp(`(?:^| )(?:(?:be|get|gets|have (?:it|them|this|that|(?:the|all) (?:\\S+ ){0,3}?\\S+)) ?(${DONE})|(goes|go|going) (?:live|public|online))(?= |$)`, 'u')
const NOT = /(?:^| )(?:don t|do not|doesn t|never|not|nothing|without|instead of|rather than|đừng|không được|khoan|chưa|đừng có)(?: |$)/u
/** "Before you publish it", "if we delete them": nobody asks for it there. "If it is ready publish it" does. */
const WHEN = /(?:^| )(?:before|whether|if|until|when|after|once)(?: (?:to|you|we|i|they|he|she|it|the \S+|\S+))?$/u
/** Somebody by name, who is no agent: only the capital tells. */
const NAME = '(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|I|English|Vietnamese|Europe)\\b)(\\p{Lu}\\p{Ll}+)'
const TO_NAMED: Array<[Lasting, RegExp]> = [
  ['access', new RegExp(`\\b(?:[Ll]et ${NAME} in\\b|[Gg]ive ${NAME} (?:the|a|our) (?:\\p{L}+ )?(?:password|key|login))`, 'u')],
  ['write', new RegExp(`\\b(?:[Ss]end|[Ff]orward|[Ww]rite)(?: (?!me\\b)\\p{L}+){0,4}? to ${NAME}|\\b(?:[Ss]end|[Cc]all|[Pp]hone|[Rr]ing|[Mm]essage|[Tt]ext|[Ee]-?mail|[Ww]rite|[Ii]nvite|[Cc]ontact) ${NAME}|\\b[Ll]et ${NAME} know\\b`, 'u')],
]
const partsOf = (text: string): string[] => text.split(/[.,;:!?…]+(?:\s+|$)|\s[-–—]\s/u).map(plain).filter(Boolean)
/** A clause, and each half of it: "don't wait and publish it" does ask for that. */
const clausesOf = (text: string): string[] => partsOf(text).flatMap((part) => { const halves = part.split(/ (?:and then|and|but|then|nhưng|rồi|và) /u); return halves.length > 1 ? [...halves, part] : [part] })
const IS_NOT = (before: string): boolean => NOT.test(`${before} `) || WHEN.test(before.trim())

/** "OK if I delete them?" asks for it, as "shall I" does. */
const MAY = /^(?:(?:is it |are you )?(?:ok|okay|fine|all right|alright) if|(?:(?:do|would) you )?mind if) /u

/** What [words] would have done, clause by clause. [agents]: ours, by name; what goes to them stays inside. */
export function lastingOf(words: string, agents: string[] = []): Lasting | undefined {
  const names = agents.map(plain), isOurs = (clause: string): boolean => names.some((name) => ` ${clause} `.includes(` to ${name} `) || ` ${clause} `.includes(` with ${name} `))
  const isTrial = TRIAL.test(plain(words))
  for (const part of clausesOf(words)) {
    const clause = part.replace(MAY, '')
    for (const [is, how] of ways) {
      const at = how.exec(clause)
      if (!at || IS_NOT(clause.slice(0, at.index)) || NOT.test(at[0]) || /^ (?:nothing|none|no)(?= |$)/u.test(clause.slice(at.index + at[0].length))) continue
      if (is === 'publish' && (TRIAL.test(clause.slice(at.index).split(' or ')[0]!) || (isTrial && / there(?= |$)/u.test(clause)))) continue
      if (is !== 'delete' && is !== 'pay' && isOurs(clause)) continue
      return is
    }
    for (const [is, how, what] of ITS) { const at = how.exec(clause); if (at && !IS_NOT(clause.slice(0, at.index)) && what.test(plain(words)) && !isOurs(clause)) return is }
    const told = BECOMES.exec(clause)
    if (told && !IS_NOT(clause.slice(0, told.index))) return told[1] ? EFFECT[told[1]] ?? 'delete' : 'publish'
  }
  for (const [is, how] of TO_NAMED) {
    const at = how.exec(words), name = at?.slice(1).find(Boolean)
    if (at && name && !names.some((one) => one.split(' ').includes(plain(name))) && !IS_NOT(plain(words.slice(0, at.index).split(/[.,;:!?…]/u).at(-1)!))) return is
  }
  return undefined
}

const OF_KIND: Partial<Record<Decision['kind'], Lasting>> = { delete: 'delete', spend: 'pay', access: 'access' }
/** These leave it as it is, or for another day. */
const RESTS = /^(?:(?:no|not|không|chưa) )?(?:hold|leave|skip|wait|keep|postpone|delay|later|stop|don t|do not|not yet|never|giữ|để|khoan|chờ|đợi|hoãn|đừng|chưa|thôi)(?= |$)/u
const KEEPS: Array<[Lasting, RegExp]> = [
  ['delete', new RegExp(`(?:^|(?:shall|should|can|may|do) (?:i|we) )(?:keep|giữ)${OF_THINGS}(?= |$)`, 'u')],
  ['publish', /(?:^|(?:shall|should|can|may|do) (?:i|we) )(?:hold (?:\S+ ){1,5}back|(?:keep|leave) (?:\S+ ){1,5}(?:private|hidden|offline|secret))(?= |$)/u],
]
/** What [d]'s [option] would have done, by its own words, else by what is asked and its kind; without one, what any of them would. */
export function lastingIn(d: Pick<Decision, 'kind' | 'question' | 'spoken' | 'options'>, option?: number, agents: string[] = []): Lasting | undefined {
  if (option === undefined) return d.options.map((_, at) => lastingIn(d, at, agents)).find(Boolean)
  const words = d.options[option]!, said = plain(words), own = lastingOf(words.replace(/^(?:yes|no|có|không)(?=\W)[\s,.:–-]*/iu, ''), agents)
  if (own) return own
  // "Keep the old photos?" "No."
  if (/^(?:no|không)$/u.test(said)) return KEEPS.map(([is, how]) => (how.test(plain(d.question)) ? is : undefined)).find(Boolean)
  if (NO_OPTION.test(said) || RESTS.test(said) || TRIAL.test(said)) return undefined
  // A yes, or one of several ways: "tonight" of "publish it tonight, or on Monday?". Another job than the one asked about is its own.
  if (!isOnlyThat(said) && d.options.some((one) => lastingOf(one, agents))) return undefined
  return lastingOf(d.question, agents) ?? lastingOf(d.spoken, agents) ?? OF_KIND[d.kind]
}
const isOnlyThat = (said: string): boolean => /^(?:yes|có|ok|okay|sure|do it|go ahead|ừ|được|đồng ý|làm)(?= |$)/u.test(said)
