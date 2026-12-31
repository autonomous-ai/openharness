import { describe, expect, it } from 'vitest'
import { dueSaid } from './deadline.js'
import { againAt, offersToKeep, wantsTime } from './time.js'

const gate = { options: ['Yes, open it', 'No, keep it shut'], spoken: 'The new gate is in. Open it tonight?', yes: 0, no: 1 }

it.each([
  'let me think about it', 'Let me think.', 'hmm, let me think about it for a bit', "I'll think about it", 'I need to think about that first', 'let me ask my neighbour', "I'm not sure. Let me ask the gardener, I'll get back to you.", "I'll check with Kim first", 'let me sleep on it',
  "I'll let you know", 'hold on to it', 'keep it for me', 'bring it back to me later', 'come back to me on that', 'give me some time', 'I need a day', 'để anh nghĩ đã', 'để anh hỏi vợ đã', 'cho anh hỏi vợ đã', 'cho anh nghĩ chút', 'cho anh xem đã', 'cho anh coi lại', 'để anh xem', 'chờ anh xem đã', 'lát nữa anh trả lời', 'giữ đó cho anh',
])('"%s" wants time', (words) => { expect(wantsTime(words, gate)).toBe(true) })

it.each(['open it', 'yes', 'no', 'not tonight', 'open it, and let me know', 'let me ask you something', 'yes, let me check it after', 'how long does it take', 'tell Docs to think about it', 'keep it shut', 'hold it', 'okay', 'that sounds right', 'mở đi', 'wait until Monday', 'should I ask Kim?', 'cho anh hỏi chút', 'cho anh hỏi cái này', 'cho hỏi, Docs sao rồi', 'cho anh xem Docs làm tới đâu rồi', 'cho anh coi trang mới'])('"%s" does not', (words) => { expect(wantsTime(words, gate)).toBe(false) })

it('where Chief had just offered to keep it, a yes to that is that', () => {
  for (const said of ['I can hold the question until you are back.', 'Shall I keep it for later?', 'I can come back with it when you know.', 'Để em giữ lại đến khi anh hỏi xong nhé?']) expect(offersToKeep(said), said).toBe(true)
  for (const said of ['Open it tonight?', 'Two pages are live.', 'I can ask Docs.', "I'll ask again in two hours. Docs asks: The lamps are ready. Shall we take them?", 'Để em hỏi lại sau. Lấy mấy cái đèn đó không?']) expect(offersToKeep(said), said).toBe(false)
  for (const words of ['Hold it. Yes. That sounds right. Send it back to me.', 'yes', 'okay, hold it', 'keep it', 'that sounds good']) expect(wantsTime(words, gate, true), words).toBe(true)
  // Nor is a yes with an order after it: that order is what they want.
  for (const words of ['no, open it', 'open it', 'Yeah. Tell tell it to check the camera and the speaker.', 'Okay, ask Docs for the plan.', 'yes, and tell Site to stop']) expect(wantsTime(words, gate, true), words).toBe(false)
})

describe('when it comes again', () => {
  const now = new Date(2026, 11, 29, 16, 0).getTime(), at = (hour: number, minute = 0): string => new Date(2026, 11, 29, hour, minute).toISOString(), clock = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)
  it('is an hour, or their own time, or before its own where that is sooner', () => {
    expect(clock(againAt({}, undefined, now).until)).toBe('17:00')
    expect(clock(againAt({}, now + 3 * 3_600_000, now).until)).toBe('19:00')
    expect(clock(againAt({ due: at(21) }, undefined, now).until)).toBe('17:00')
    expect(againAt({ due: at(21) }, undefined, now).due).toBeUndefined()
    expect(clock(againAt({ due: at(16, 30) }, undefined, now).until)).toBe('16:20')
    expect(clock(againAt({ due: at(21) }, now + 24 * 3_600_000, now).until)).toBe('20:45')
    // One that is over already is no reason.
    expect(againAt({ due: at(15) }, undefined, now)).toEqual({ until: now + 3_600_000 })
  })
  it('and that is told in one sentence', () => {
    expect(dueSaid(Date.parse(at(21)), 'Site', now, 'en')).toBe("[calm] Site needs your answer tonight at 9, so I'll ask you before that.")
    expect(dueSaid(Date.parse(at(16, 30)), 'Site', now, 'en')).toBe("[calm] Site needs your answer in 30 minutes, so I'll ask you before that.")
  })
})

it('to keep it is an answer, and to keep it for them is time', () => {
  const d = { options: ['Drop it', 'Keep it'], spoken: 'Drop the label, or keep it?' }
  for (const words of ['giữ lại', 'giữ lại đi', 'giữ nó']) expect(wantsTime(words, d), words).toBe(false)
  for (const words of ['giữ giùm anh', 'giữ lại giúp anh tới mai', 'giữ cho anh', 'giữ cái này cho anh nhé']) expect(wantsTime(words, d), words).toBe(true)
})

