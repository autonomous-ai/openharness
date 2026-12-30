/**
 * What cannot be taken back: what deletes, pays, publishes, writes to people outside or gives access. It needs a second, fresh yes, and is never asked of
 * two agents at once. It goes by the effect that is told, and inspects no command: an ordinary merge or push is none, and one that is said to go live is.
 */
import type { Decision } from '../types.js'
import { NO_OPTION, plain } from './heard.js'

export type Lasting = 'delete' | 'pay' | 'publish' | 'write' | 'access'

const OF_THINGS = '(?: \\S+){0,4}? (?:photos?|pictures?|images?|files?|folders?|data|database|tables|records?|recordings?|history|backups?|accounts?|users?|customers?|messages?|mails?|emails?|drafts?|notes|documents?|posts?|branch(?:es)?|logs?|repo|repository|orders|everything|all of (?:it|them)|signs?|videos?|disk|drive)'
const PEOPLE = '(?:customers?|clients?|users?|subscribers?|guests?|visitors?|members?|drivers?|neighbou?rs?|parents?|everyone|everybody|people|(?:the )?(?:press|public|plumber|landlord|bank|supplier|suppliers|list))'
const LETTER = '(?:letters?|e ?mails?|mails?|newsletters?|invitations?|invites?|sms|offers?|invoices?|quotes?|contracts?|surveys?|reminders? to)'
const THING = '(?: \\S+){1,5}?'
/** How each is asked for: at the head of a clause, or behind "to", "shall I", "please" and the like. */
const ASKED: Array<[Lasting, string]> = [
  ['access', `(?:give|grant|get|allow)${THING} (?:access|permissions?|rights|(?:(?:the|a|its|their|our) (?:\\S+ )?)(?:password|key|login))|grant|make${THING} (?:an )?(?:admin|owner)|share${THING} with|cấp quyền|cho${THING} (?:quyền|vào xem)|chia sẻ`],
  ['delete', `delete|erase|wipe|purge|destroy|overwrite|(?:remove|drop|clear(?: out)?|reset|discard|throw away|get rid of)${OF_THINGS}|xoá|xóa`],
  ['pay', `pay|buy|purchase|subscribe|refund|renew|donate|order (?:it|them|a|an|the|another|one|two|three|four|five|ten|more|new|\\d+)(?!(?: \\S+){0,4} (?:by|as|from) )|rent (?:a|an|the)|book (?:a|an|the)|spend (?:\\$|\\d|the money|money)|charge (?:the|their|his|her|my|our)|transfer (?:the money|money|\\$|\\d)|mua|trả tiền|thanh toán|đặt mua|chuyển tiền|gia hạn|hoàn tiền`],
  ['write', `(?:send|mail|write)${THING} to (?:(?:all|the|our|my|every) )*${PEOPLE}|(?:send|write) to ${PEOPLE}|send(?: (?:all|the|our|my|a|an))* ${PEOPLE}(?= )|(?:send|write)(?: \\S+){0,3}? ${LETTER}|(?:e ?mail|text|invite|notify|write|message|reply to|answer)(?: (?:all|the|our|my|to))* (?:${PEOPLE}|\\S+ customers?)|invite|(?:gửi|viết|nhắn)(?: \\S+){0,4}? (?:thư|mail|email|tin|khách|khách hàng|mọi người)|mời`],
  ['publish', `(?:run|allow|start|do|try) (?:the |a )?(?:npm )?(?:publish|deploy|release|launch)|publish|deploy|release|launch|announce|tweet|ship|post(?! office)|roll(?: \\S+){0,3}? out|go live|go public|(?:put|push|set|bring|take|get)${THING} (?:live|online)|make${THING} public|open${THING} to (?:the )?(?:public|everyone|everybody|customers|all)|send${THING} to the (?:app|play) store|live (?:today|tonight|now|tomorrow|on|at|before|after|this)|đăng|phát hành|công bố|triển khai|đưa(?: \\S+){0,4}? lên mạng`],
]
const HEAD = '(?:(?:please|just|now|also|then|and|or|so|yes|ok|okay|go ahead and|let s|to|i|we|you|shall|should|can|could|may|will|would|must|want|vậy|thì|rồi|luôn|đi|hãy|cứ|em|anh|mình|có|bảo \\S+|nhờ \\S+|kêu \\S+) )*'
/** What "it" is, where another sentence names it: "the letter is ready. Send it?" */
const ITS: Array<[Lasting, RegExp, RegExp]> = [
  ['write', /(?:^| )send (?:it|them|these|this)(?= (?:now|today|tonight|tomorrow|as|or|off|out|then|on)(?: |$)|$)/u, new RegExp(`(?:^| )${LETTER}(?= |$)`, 'u')],
  ['delete', /(?:^| )(?:remove|clear|drop|discard|reset) (?:it|them|these|all of (?:it|them))(?= |$)/u, new RegExp(`${OF_THINGS.replace('(?: \\S+){0,4}? ', '(?:^| )')}(?= |$)`, 'u')],
]
/** Nobody outside sees it there. */
const TRIAL = /(?:^| )(?:staging|(?:test|dev|local|trial) (?:server|site|machine|phone|copy|shop)|localhost|sandbox|preview)(?= |$)/u
const DONE = '(?:deleted|erased|wiped|purged|destroyed|overwritten|paid|bought|published|deployed|released|launched|announced|posted|shipped)'
const EFFECT: Record<string, Lasting> = { deleted: 'delete', erased: 'delete', wiped: 'delete', purged: 'delete', destroyed: 'delete', overwritten: 'delete', paid: 'pay', bought: 'pay' }
const ways = ASKED.map(([is, how]): [Lasting, RegExp] => [is, new RegExp(`(?:^${HEAD}|(?:^| )(?:to|please|and|then|or|also|shall i|shall we|should i|should we|can i|can we|may i|i ll|we ll|and i|rồi|và|(?:have|let|ask|tell) \\S+(?: to)?) )(?:${how})(?= |$)`, 'u')])
/** "It goes live at noon", "should they be deleted": told of the thing. */
const BECOMES = new RegExp(`(?:^| )(?:(?:be|get|gets|have (?:it|them|this|that|(?:the|all) (?:\\S+ ){0,3}?\\S+)) ?(${DONE})|(goes|go|going) (?:live|public|online))(?= |$)`, 'u')
const NOT = /(?:^| )(?:don t|do not|doesn t|never|not|nothing|without|instead of|rather than|before|whether|if|until|đừng|không được|khoan|chưa|đừng có)(?: |$)/u
const clausesOf = (text: string): string[] => text.split(/[.,;:!?…]+(?:\s+|$)|\s[-–—]\s/u).map(plain).filter(Boolean)

/** What [words] would have done, clause by clause. */
export function lastingOf(words: string): Lasting | undefined {
  for (const clause of clausesOf(words)) {
    for (const [is, how] of ways) {
      const at = is === 'publish' && TRIAL.test(plain(words)) ? null : how.exec(clause)
      if (at && !NOT.test(clause.slice(0, at.index + at[0].length)) && !/^ (?:nothing|none|no)(?= |$)/u.test(clause.slice(at.index + at[0].length))) return is
    }
    for (const [is, how, what] of ITS) { const at = how.exec(clause); if (at && !NOT.test(clause.slice(0, at.index + 1)) && what.test(plain(words))) return is }
    const told = BECOMES.exec(clause)
    if (told && !NOT.test(clause.slice(0, told.index + 1))) return told[1] ? EFFECT[told[1]] ?? 'publish' : 'publish'
  }
  return undefined
}

const OF_KIND: Partial<Record<Decision['kind'], Lasting>> = { delete: 'delete', spend: 'pay', access: 'access' }
/** These leave it as it is, or for another day. */
const RESTS = /^(?:(?:no|not|không|chưa) )?(?:hold|leave|skip|wait|keep|postpone|delay|later|stop|don t|do not|not yet|never|giữ|để|khoan|chờ|đợi|hoãn|đừng|chưa|thôi)(?= |$)/u
/** What [d]'s [option] would have done, by its own words, else by what is asked and its kind; without one, what any of them would. */
export function lastingIn(d: Pick<Decision, 'kind' | 'question' | 'spoken' | 'options'>, option?: number): Lasting | undefined {
  if (option === undefined) return d.options.map((_, at) => lastingIn(d, at)).find(Boolean)
  const words = d.options[option]!, said = plain(words), own = lastingOf(words.replace(/^(?:yes|no|có|không)(?=\W)[\s,.:–-]*/iu, ''))
  if (own || NO_OPTION.test(said) || RESTS.test(said)) return own
  // A yes, or one of several ways: "tonight" of "publish it tonight, or on Monday?". Another job than the one asked about is its own.
  if (!isOnlyThat(said) && d.options.some((one) => lastingOf(one))) return undefined
  return lastingOf(d.question) ?? lastingOf(d.spoken) ?? OF_KIND[d.kind]
}
const isOnlyThat = (said: string): boolean => /^(?:yes|có|ok|okay|sure|do it|go ahead|ừ|được|đồng ý|làm)(?= |$)/u.test(said)
