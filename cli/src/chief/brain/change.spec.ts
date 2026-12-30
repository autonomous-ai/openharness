import { expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { changeOf, isForNext, lastOf } from './change.js'
import { plain } from './heard.js'
import { holdsBack } from './words.js'

const van = { agent: 'van', question: 'Blue or white for the van?', spoken: 'The van is drawn in two colours. Blue, or white?', options: ['Blue', 'White'], topic: 'Van colour', call: 0 } as unknown as Decision
const oak = { agent: 'shelf', question: 'Order the oak tonight?', spoken: 'The oak is in the shop. Order it tonight?', options: ['Yes, order it', 'No, wait for a price'], topic: 'Shelf order', facts: [], why: 'It is cheap today.' } as unknown as Decision
const change = (heard: string, asked?: Decision, tongue: 'en' | 'vi' = 'en', decision: Decision | undefined = van) => changeOf(heard, { agents: ['van'], decision }, asked, false, () => 'Van', tongue)

it.each([undefined, oak])('another choice for the one they just answered, whatever is before them since', (asked) => {
  for (const words of ['no, I meant white', 'sorry, white', 'actually make it white', 'white', 'wait, not blue', 'no, the other one', 'No. White.']) expect(change(words, asked), words).toMatchObject({ agents: ['van'], words: 'White, instead of my last answer.', said: '[curious] Shall I tell Van: white instead?' })
  for (const words of ['cancel that', 'undo that', 'wait, I changed my mind', 'take that back', 'please cancel it']) expect(change(words, asked), words).toMatchObject({ said: "[calm] I've already sent it to Van. Should I ask Van to stop?" })
  expect(change('à nhầm, white', asked, 'vi')?.said).toBe('[curious] Nhắn Van: white, thay cho câu trước nhé?')
  expect(change('đổi ý rồi', asked, 'vi')?.said).toBe('[calm] Đã gửi cho Van rồi. Nhắn Van dừng lại nhé?')
})

it('nothing of the kind', () => {
  for (const words of ['no', 'yes', 'order it', 'no, wait for a price', 'not tonight', 'no, tomorrow', 'blue', 'okay', 'thanks', 'what about white?', 'the oak is fine']) expect(change(words, oak), words).toBeUndefined()
  for (const words of ['yes', 'blue', 'thanks', 'that is all', 'what else', 'thôi', 'is it white?']) expect(change(words), words).toBeUndefined()
  expect(changeOf('cancel that', undefined, undefined, false, () => 'Van', 'en')).toBeUndefined()
  expect(changeOf('cancel that', { agents: [] }, undefined, false, () => 'Van', 'en')).toBeUndefined()
})

it('a halt is one only where nothing was asked since', () => {
  for (const words of ['wait, no', 'no wait', 'actually no', 'no']) expect([change(words)?.said, change(words, oak)], words).toEqual(["[calm] I've already sent it to Van. Should I ask Van to stop?", undefined])
  // Of an order, and of more than one agent.
  expect(changeOf('cancel that', { agents: ['van', 'shelf'] }, undefined, false, () => 'Van', 'en')?.said).toBe("[calm] I've already sent it to them. Should I ask them to stop?")
})

it('of yes and no in one breath, the last', () => {
  for (const [words, last] of [['no wait yes', 'yes'], ['yes. wait. no.', 'no'], ['yes, no, yes', 'yes'], ['no I mean yes', 'yes'], ['ừ mà thôi', 'no'], ['yeah, actually no', 'no']]) expect(lastOf(words), words).toBe(last)
  for (const words of ['chưa được', 'không được', 'chưa được đâu', 'yes', 'no', 'yes yes', 'no no', 'no, keep it', 'yes but not tonight', 'wait']) expect(lastOf(words), words).toBeUndefined()
})

it('the first words after "Sent!" and the next question are for that one only where they say so', () => {
  const oak_ = { ...oak, yes: 0, no: 1 } as Decision
  for (const words of ['yes', 'no', 'order it', 'yes, but not on Friday', 'no, wait for a price', 'not tonight', 'only the oak', 'how much is it?', "I don't know", 'tell Mail to stop', 'good']) expect(isForNext(words, oak_), words).toBe(true)
  for (const words of ['no, green', 'only the front', 'but only the front', 'both', 'neither', 'with a white frame', 'không, vàng']) expect(isForNext(words, oak_), words).toBe(false)
  // "No wait" is for what was just sent, and "no" is not.
  const first = (heard: string) => changeOf(heard, { agents: ['van'], decision: van }, oak_, true, () => 'Van', 'en')?.said
  expect([first('no wait'), first('oh no'), first('no'), first('no no'), first('wait')]).toEqual(["[calm] I've already sent it to Van. Should I ask Van to stop?", "[calm] I've already sent it to Van. Should I ask Van to stop?", undefined, undefined, undefined])
})

it('"never mind" takes back what was just sent, where nothing was asked since', () => {
  const said = (heard: string, asked?: Decision, isFirst = false) => changeOf(heard, { agents: ['van'], decision: undefined }, asked, isFirst, () => 'Van', 'en')?.said
  for (const words of ['never mind', 'Nevermind.', 'forget it', 'oh, forget about it', 'actually, never mind that', 'thôi bỏ đi']) expect(said(words), words).toBe("[calm] I've already sent it to Van. Should I ask Van to stop?")
  // It may be to what was asked since: that is let go of then.
  expect([said('never mind', van), said('never mind', van, true)]).toEqual([undefined, "[calm] I've already sent it to Van. Should I ask Van to stop?"])
  for (const words of ['never mind the rain', 'I will never forget it', 'forget the old photo', 'do you mind']) expect(said(words), words).toBeUndefined()
})

it('what only holds back takes nothing back where something was asked since, and halts what was sent where nothing was', () => {
  const said = (heard: string, asked?: Decision) => changeOf(heard, { agents: ['van'], decision: van }, asked, asked !== undefined, () => 'Van', 'en')?.said
  for (const words of ['not yet', 'no, not yet', "don't do it", "don't do that", 'wait, not yet', 'khoan đã']) expect(said(words, oak), words).toBeUndefined()
  for (const words of ['not yet', 'no, not yet', 'wait, not yet', "don't do that", 'khoan đã']) expect(said(words), words).toBe("[calm] I've already sent it to Van. Should I ask Van to stop?")
  for (const words of ['not yet', 'wait with that', 'hold it for now', "I'd wait", "I'd rather wait until Monday", "don't order it yet", "no, don't", 'chưa vội', 'khoan làm đã']) expect(holdsBack(plain(words)), words).toBe(true)
  // It names something, says when to do it, goes ahead, or takes it back: that may be to the one before.
  for (const words of ['hold the green one', 'wait for the paint', 'after lunch', 'actually, hold that', 'not the front', "don't paint the door yet", 'hold', 'wait', 'no wait', 'oh no', 'yes', 'why not', 'yes, not yet', "don't stop", "don't wait"]) expect(holdsBack(plain(words)), words).toBe(false)
})
