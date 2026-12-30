/** What a few words are to, once Chief has said what it would do behind the question. Made-up questions only. */
import { describe, expect, it } from 'vitest'
import { choiceOf, goesAhead } from '../brain/choice.js'
import { understood, type Advice } from '../brain/heard.js'
import { yesTo } from './yesTo.js'

const BETA = { question: 'Open the beta tonight?', spoken: 'The beta is ready. Open it to everyone tonight?', options: ['Yes, open it', 'No, keep it closed'], yes: 0, no: 1 }
const SITE = { question: 'Now, or on Monday?', spoken: 'Site is ready. Open it now, or on Monday?', options: ['Open it now', 'Open it on Monday'] }
const PLAN = { question: 'Which plan?', spoken: 'There are three plans. Which one?', options: ['The short one', 'The long one', 'None of them'] }
type Asked = typeof SITE & { yes?: number; no?: number }
/** What they choose, "?" where it is said back first. */
const is = (d: Asked, option: number | undefined, words: string, more: Partial<Advice> = {}): string => {
  const asked = { ...d, ...(option !== undefined && { advice: { option, said: 'x', ...more } }) }
  const one = goesAhead(asked, words) ?? understood(asked, words) ?? choiceOf(asked, words)
  return typeof one === 'object' ? `${d.options[one.option]}${one.sure ? '' : '?'}` : String(one)
}

describe('a bare yes takes what Chief would do', () => {
  it.each(['Yes.', 'Yeah.', 'Okay.', 'Sure.', 'Yes please.', 'That one.', 'As you say.', 'Do as you say.', 'Ừ.', 'Ok em.', 'Theo em.', 'Được.'])('%s', (words) => {
    expect([is(BETA, 0, words), is(BETA, 1, words), is(SITE, 1, words), is(SITE, 0, words), is(PLAN, 0, words)]).toEqual(['Yes, open it', 'No, keep it closed', 'Open it on Monday', 'Open it now', 'The short one'])
  })
  it('and without one it is to the question, as before', () => {
    expect([is(BETA, undefined, 'Yes.'), is(SITE, undefined, 'Yes.'), is(PLAN, undefined, 'Yes.'), is(SITE, undefined, 'That one.')]).toEqual(['Yes, open it', 'either', 'either', 'undefined'])
  })
  it('said back where they cut in on it, unless the question takes the same', () => {
    expect([is(BETA, 1, 'Yes.', { isCut: true }), is(BETA, 0, 'Yes.', { isCut: true }), is(SITE, 1, 'Yes.', { isCut: true })]).toEqual(['No, keep it closed?', 'Yes, open it', 'Open it on Monday?'])
  })
  it('and said back where they only like it', () => {
    expect([is(SITE, 1, 'Great.'), is(BETA, 1, 'I think so.')]).toEqual(['Open it on Monday?', 'No, keep it closed?'])
  })
})

describe('seen as Chief does, or not', () => {
  it.each(['Me too.', 'Same here.', 'I agree with you.', 'Good call.', 'Fair enough.', 'So would I.', 'My thoughts exactly.', "That's what I'd do.", 'Do that.', "Let's do that.", 'Anh cũng nghĩ vậy.', 'Nghe em.', 'Cứ vậy đi.'])('%s', (words) => {
    expect([is(BETA, 1, words), is(SITE, 1, words)]).toEqual(['No, keep it closed', 'Open it on Monday'])
  })
  it.each(['I disagree.', "I wouldn't.", "No, I don't agree.", 'Anh không nghĩ vậy.', 'Anh thấy khác.'])('%s', (words) => {
    expect([is(BETA, 1, words), is(SITE, 1, words), is(PLAN, 0, words)]).toEqual(['Yes, open it?', 'Open it now?', 'neither'])
  })
  it.each(['If you say so.', 'If you think so.', 'Well, if you insist.'])('%s is said back', (words) => expect([is(BETA, 1, words), is(BETA, undefined, words)]).toEqual(['No, keep it closed?', 'undefined']))
  it("and none of them is an answer without it", () => expect(['Me too.', 'Good call.', 'I disagree.', 'Nghe em.'].map((words) => is(BETA, undefined, words))).toEqual(['undefined', 'undefined', 'undefined', 'undefined']))
})

describe('what could be to the question, or to that', () => {
  it('a no is the question\'s, and said back where Chief would not do it either', () => {
    expect([is(BETA, 0, 'No.'), is(BETA, 1, 'No.'), is(BETA, 1, 'Không.'), is(BETA, 1, 'Nope.')]).toEqual(['No, keep it closed', 'No, keep it closed?', 'No, keep it closed?', 'No, keep it closed?'])
  })
  it.each(["Don't.", "Don't do it.", "I'd rather not.", 'Not yet.', 'Đừng.', 'Chưa.'])('%s is of the thing itself, and clear', (words) => expect(is(BETA, 1, words)).toBe('No, keep it closed'))
  it('of two ways a no leaves the other one, said back; of more it leaves it open', () => {
    expect([is(SITE, 1, 'No.'), is(SITE, 0, 'No.'), is(PLAN, 0, 'No.')]).toEqual(['Open it now?', 'Open it on Monday?', 'neither'])
  })
  it.each(['Do it.', 'Go ahead.', 'Go for it.', 'Làm đi.'])('%s is to do it, and said back where Chief would not', (words) => {
    expect([is(BETA, 0, words), is(BETA, 1, words), is(SITE, 1, words)]).toEqual(['Yes, open it', 'Yes, open it?', 'Open it on Monday'])
  })
  // Each of these had sent the "leave it" that Chief would have done.
  it.each(['Good, do it.', 'Nice, do it.', 'Perfect, do it.', 'So do it.', 'Lovely, go for it.', 'Awesome. Go ahead.', "Let's go.", 'Yeah, okay, go.', 'Go.', 'Okay, go.', 'Please do.', 'Tốt, làm đi.', 'Hay đó, làm đi.', 'Approve.', 'Approve it.', 'Approved.', 'Duyệt đi em.', 'Take it.', 'Yes, do it now.', 'Ok làm luôn đi.'])('%s is never what Chief would do instead', (words) => {
    expect(is(BETA, 1, words)).not.toBe('No, keep it closed')
    expect(is({ ...BETA, spoken: 'The lamp is mended. Hang it up today?', options: ['Hang it up today', 'Leave it for now'], yes: 0, no: 1 }, 1, words)).not.toBe('Leave it for now')
  })
  it('nor where neither option lets it rest', () => {
    const lamp = { ...BETA, spoken: 'The lamp works. Use the new cable?', options: ['Use the new cable', 'Use the old one'], yes: 0, no: 1 }
    for (const words of ['Good, do it.', 'So do it.', 'Vậy làm đi.', 'Thế thì làm đi.', "Let's go.", 'Approved.', 'Do it.']) expect([words, is(lamp, 1, words)]).toEqual([words, 'Use the new cable?'])
    for (const words of ['Do that.', 'Do so.', 'Do as you say.', "Let's go with yours.", 'Làm vậy đi.', 'Vậy đi.', 'Cứ thế đi.']) expect([words, is(lamp, 1, words)]).toEqual([words, 'Use the old one'])
  })
  it.each(['The other one.', 'No, the other one.', "I'd rather the other one.", 'Cái kia.'])('%s', (words) => expect([is(SITE, 1, words), is(SITE, undefined, words)]).toEqual(['Open it now?', 'undefined']))
})

describe('their own words stand over it', () => {
  it.each<[Asked, number, string, string]>([
    [BETA, 1, 'Open it.', 'Yes, open it'], [BETA, 1, 'Yes, open it.', 'Yes, open it'], [BETA, 1, 'No, open it.', 'Yes, open it'], [BETA, 1, 'No, keep it closed.', 'No, keep it closed'], [BETA, 1, 'Yes, keep it closed.', 'No, keep it closed'],
    [BETA, 0, 'Keep it closed.', 'No, keep it closed'], [BETA, 0, 'No, keep it closed.', 'No, keep it closed'], [SITE, 1, 'Now.', 'Open it now'], [SITE, 1, 'No, now.', 'Open it now'], [SITE, 1, 'No, open it now.', 'Open it now'], [SITE, 0, 'On Monday.', 'Open it on Monday'], [SITE, 0, 'Yes, on Monday.', 'Open it on Monday'],
  ])('%j, with the %ith said: %s', (d, option, words, chosen) => expect(is(d, option, words)).toBe(chosen))
})

describe('a yes or a no in their own words, and what it is to', () => {
  const to = (d: Asked, option: number, words: string): string | undefined => yesTo({ ...d, advice: { option, said: 'x' } }, words)
  it.each(['Yes, but only for the team.', 'Yes, but not tonight.', 'Yes, in five minutes.', 'Okay, but tell them why.', 'Sure, after lunch.', 'Yes but only until Friday.', 'Go ahead, but only for the team.', 'Good, but not for everybody.', 'Ừ, nhưng chỉ cho nhóm thôi.', "No, that's fine.", 'No, go ahead.', 'No, it is ready now.'])('%s: to either, where Chief would not', (words) => {
    expect(to(BETA, 1, words)).toBe('either')
  })
  it.each(['Yes, but only for the team.', 'Yes, but not tonight.', 'Okay, but tell them why.', 'Sure, after lunch.', 'No, not before Friday.'])('%s: as clear as ever, where it would', (words) => expect(to(BETA, 0, words)).toBeUndefined())
  it.each(['Yes, but only after lunch.', 'Okay, but tell them first.', 'Sure, in the morning.', 'Yes, on Monday after lunch.'.replace('on Monday ', '')])('%s: to that, of two ways', (words) => expect(to(SITE, 1, words)).toBe('advice'))
  it.each(['Yes, open it, but only for the team.', 'Yes, keep it closed until Friday.', 'No, open it for the team.', 'No, not before Friday.', 'No, wait until Monday.', 'No, not yet.', 'Yes.', 'No.', 'Yes, thanks, bye.', 'Only for the team.', 'Until Friday.'])('%s: it says which, or nothing of a yes', (words) => {
    expect(to(BETA, 1, words)).toBeUndefined()
  })
  it.each(['good morning', 'nice shirt', 'okay so what is it', 'sure what have you got', 'yeah what is it', 'go to the shop', 'go back to yellow', 'có nên huỷ dự án không', 'yes, put them up', 'yes, the green box', 'yes and close it again on Friday', 'ừ nói đi', 'okay, the green box then'])('%s: is no yes to it', (words) => {
    expect(to(SITE, 1, words)).toBeUndefined()
  })
  it('and with none said it is nothing', () => expect(yesTo(BETA, 'Yes, but only for the team.')).toBeUndefined())
})
