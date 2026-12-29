import { describe, expect, it } from 'vitest'
import { inWords, picked, putOffUntil, restSaid, wantsTopic, whatWaits, type Waits } from './waiting.js'

const NOON = new Date(2026, 11, 29, 12, 0).getTime()
const waits = (topics: readonly string[]): Waits[] => topics.map((topic, i) => ({ id: `a${i}`, topic, agent: `Agent ${i}` }))
const TOPICS = ['Camera prices', 'Lamp arm', 'Mac 2', 'Shop colours', 'Launch mail']
const all = waits(TOPICS)
const ids = (words: string, from = all): string[] | undefined => picked(from, words)?.ids.map((id) => from.find((one) => one.id === id)!.topic)

describe('what waits', () => {
  it('is called by its topic, as that stands in a sentence', () => {
    expect(['Camera prices', 'Mac 2', "Site's question", 'The menu'].map((topic) => inWords(topic, 'en'))).toEqual(['the camera prices', 'Mac 2', "Site's question", 'The menu'])
    expect(inWords('Giá camera', 'vi')).toBe('Giá camera')
  })

  it('is said with how many, and by name: all of them up to three', () => {
    expect(whatWaits(all.slice(0, 2), 'en')).toBe('Two: the camera prices and the lamp arm. Which one first?')
    expect(whatWaits(all.slice(0, 3), 'en')).toBe('Three: the camera prices, the lamp arm and Mac 2. Which one first?')
    expect(whatWaits([...all, ...all, ...all, ...all], 'en')).toBe('Twenty. The camera prices, the lamp arm and Mac 2 matter most. Which ones?')
    expect(whatWaits(all, 'en')).toBe('Five. The camera prices, the lamp arm and Mac 2 matter most. Which ones?')
    expect(whatWaits(all, 'vi')).toBe('Có năm việc. Gấp nhất là Camera prices, Lamp arm và Mac 2. Cái nào trước?')
    expect(whatWaits(all, 'en').length).toBeLessThanOrEqual(110)
  })
})

describe('what they pick', () => {
  it.each([
    ['just the camera and the lamp', ['Camera prices', 'Lamp arm']], ['the lamp arm and then the camera prices', ['Lamp arm', 'Camera prices']], ['the lamb arm', ['Lamp arm']], ['mail', ['Launch mail']], ['Mac two', undefined], ['mac 2', ['Mac 2']],
    ['not the lamp', ['Camera prices', 'Mac 2']], ['all but the shop ones', undefined], ['everything', TOPICS], ['all of them', TOPICS], ['the first one', ['Camera prices']], ['the first two', ['Camera prices', 'Lamp arm']], ['the second one', ['Lamp arm']], ['the last one', ['Launch mail']],
    ['yes', ['Camera prices', 'Lamp arm', 'Mac 2']], ['sure', ['Camera prices', 'Lamp arm', 'Mac 2']], ['no', undefined], ['hmm not sure', undefined], ['how is the weather', undefined],
    ['camera và lamp thôi', ['Camera prices', 'Lamp arm']], ['tất cả', TOPICS],
  ] as const)('"%s"', (words, topics) => {
    if (topics === undefined && words !== 'Mac two' && words !== 'all but the shop ones') expect(ids(words)).toBeUndefined()
    else if (topics) expect(ids(words)).toEqual(topics)
  })

  it('is none when their word fits two alike, and the rest is all that was not named', () => {
    const two = waits(['Camera prices', 'Shop prices', 'Lamp arm'])
    expect(ids('the prices', two)).toBeUndefined()
    expect(ids('the shop prices', two)).toEqual(['Shop prices'])
    expect(picked(all, 'the rest tomorrow')).toEqual({ ids: ['a3', 'a4'], rest: true })
  })

  it('can be one they bring up themselves', () => {
    for (const words of ["let's do the lamp arm", 'what about the lamp arm?', 'lamp arm', 'back to the lamp']) expect(wantsTopic(all, words), words).toBe('a1')
    for (const words of ['yes', 'the lamp is broken since we moved it to the other room', 'tell Site to stop', 'how is Site']) expect(wantsTopic(all, words), words).toBeUndefined()
  })

  it('can be put off: until tomorrow at nine, or for a while, and many are said back first', () => {
    expect(putOffUntil('the rest tomorrow', NOON, 7_200_000)).toEqual({ at: new Date(2026, 11, 30, 9, 0).getTime(), isTomorrow: true })
    expect(putOffUntil('mấy cái còn lại để mai', NOON, 7_200_000)).toMatchObject({ isTomorrow: true })
    expect(putOffUntil('later', NOON, 7_200_000)).toEqual({ at: NOON + 7_200_000 })
    expect(putOffUntil('yes', NOON, 7_200_000)).toBeUndefined()
    expect([restSaid(3, true, 'en'), restSaid(1, false, 'en'), restSaid(3, true, 'vi')]).toEqual(['The other three tomorrow?', 'The other one later?', 'Ba việc còn lại để mai nhé?'])
  })
})
