import { expect, it } from 'vitest'
import { FakeDevices } from './testing/fakes.js'
import { loudness, setLoudness } from './volume.js'

const said = {
  louder: ['louder', 'Louder!', 'a bit louder please', 'louder please', 'speak up', 'turn it up', 'volume up', 'can you speak a little louder please', 'could you turn it up a bit', 'nói to hơn chút đi', 'nói to lên một chút', 'tăng âm lượng', 'âm lượng to lên'],
  quieter: ['quieter', 'not so loud', 'turn the volume down', 'too loud', "you're too loud", 'can you be a bit quieter', 'nói nhỏ thôi', 'nói nhỏ lại đi', 'giảm âm lượng'],
  most: ['max volume', 'maximum volume', 'full volume', 'as loud as you can', 'turn it all the way up', 'volume to the max', 'nói to nhất có thể'],
  least: ['minimum volume', 'âm lượng nhỏ nhất'],
  unheard: ["I can't hear you", "sorry, I can't hear you", 'I can barely hear you', "what? I can't hear you at all", "you're too quiet", 'không nghe rõ', 'không nghe thấy gì', 'anh không nghe được', 'nói nhỏ quá', 'say that louder', 'say it again, louder', 'can you repeat that a bit louder', 'again but louder', 'nói lại to hơn đi', 'nhắc lại to lên'],
}

it('what they say of the voice, whatever they were just asked', () => {
  for (const [kind, texts] of Object.entries(said)) for (const text of texts) for (const asked of [undefined, { kind: 'ship' }, { kind: 'design' }] as const) expect(loudness(text, asked), text).toBe(kind)
  expect(['volume seven', 'set the volume to 5', 'volume at 80%', 'volume at 80 percent', 'volume 100', 'turn the volume up to eight', 'âm lượng mức bảy', 'để âm lượng 6'].map((text) => loudness(text))).toEqual([7, 5, 8, 8, 10, 8, 7, 6].map((level) => ({ level })))
})

it('words for a size are of the voice, but not with a design before them', () => {
  for (const [text, kind] of [['make it louder', 'louder'], ['can you make it a bit quieter', 'quieter'], ['to lên', 'louder'], ['to hơn nữa đi', 'louder'], ['nhỏ lại', 'quieter'], ['nhỏ lại chút', 'quieter'], ['to quá', 'quieter'], ['nhỏ quá', 'unheard'], ['to nhất', 'most']] as const) {
    expect(loudness(text), text).toBe(kind)
    expect(loudness(text, { kind: 'ship' }), text).toBe(kind)
    expect(loudness(text, { kind: 'design' }), text).toBeUndefined()
  }
})

it('a longer sentence, or one that turns an offer down, only with nothing before them', () => {
  for (const [text, kind] of [["could you talk a bit louder, I'm in the kitchen", 'louder'], ['speak up a bit, the fan is on', 'louder'], ['nói to lên chút, bên này ồn quá', 'louder'], ['speak more quietly, the baby is asleep', 'quieter'], ['turn it down', 'quieter'], ["I can't hear you over the fan", 'unheard']] as const) {
    expect(loudness(text), text).toBe(kind)
    expect(loudness(text, { kind: 'spend' }), text).toBeUndefined()
    expect(loudness(text, undefined, true), text).toBeUndefined()
  }
  // Nothing but these words is about no agent, whatever one is called that they sound like.
  for (const text of ['louder', 'get louder', 'quieter']) expect(loudness(text, undefined, true), text).toBeDefined()
})

it('somebody else who speaks up, or is to, is not Chief', () => {
  for (const text of [
    "nah, leave it alone, it'll speak up", 'wait a bit, it will speak up when it is done', 'Mia should speak up more in the meeting', 'he can talk louder than that', "let them speak up first", 'I told her to speak up',
    "she'll turn it up later", 'they never talk that much louder', "somebody has to speak up for the guests", "she'll speak more quietly next time", "he can't turn it down", 'kệ, lát nó sẽ nói to lên', 'để họ nói nhỏ lại đã',
  ]) expect(loudness(text), text).toBeUndefined()
  for (const text of ['if you could speak up, the fan is on', "you'll have to speak up, it is loud here", 'I need you to speak up a bit here', 'would you mind, speak up a little, it is loud', 'your voice should be a bit louder in here', 'it could be a bit louder in here']) expect(loudness(text), text).toBe('louder')
})

it('nothing else is', () => {
  for (const text of ['the music is too loud in the video', 'make the logo louder', 'keep it closed', 'yes', 'more', 'what is the volume of orders', 'to do list', 'turn it off', "I can't hear the difference between the two voices", 'volume two of the book', "it's too low", 'go up', 'the top one', 'full']) expect(loudness(text), text).toBeUndefined()
})

it('goes two levels at a time, to the end, and says what is so', async () => {
  const devices = new FakeDevices()
  devices.level = 7
  expect(await setLoudness(devices, 'louder', 'en')).toEqual({ said: '[cheerful] Louder now.', clear: true, level: 9 })
  expect(await setLoudness(devices, 'louder', 'en')).toEqual({ said: '[cheerful] Louder now.', clear: true, level: 10 })
  expect(await setLoudness(devices, 'unheard', 'en')).toEqual({ said: '[playful] That is as loud as I go.', clear: false, level: 10 })
  expect(await setLoudness(devices, 'quieter', 'vi')).toEqual({ said: '[calm] Nhỏ hơn rồi.', clear: false, level: 8 })
  expect(await setLoudness(devices, 'least', 'vi')).toEqual({ said: '[calm] Đây là nhỏ nhất rồi.', clear: false, level: 1 })
  expect(await setLoudness(devices, { level: 4 }, 'vi')).toMatchObject({ said: 'Âm lượng 4.', level: 4 })
  devices.level = undefined
  expect(await setLoudness(devices, 'most', 'en')).toEqual({ said: '[sorry] I could not change how loud I am.', clear: false })
})

it('a "not" before it wants none of it', () => {
  for (const words of ["don't turn it up", "please don't turn it up again", "don't turn it down", "you're not too loud", "don't speak so quietly", 'đừng nói to lên']) expect(loudness(words), words).toBeUndefined()
  for (const [words, kind] of [['no, turn it up', 'louder'], ['no turn it up a bit', 'louder'], ["I can't hear you", 'unheard'], ["you're way too loud", 'quieter']] as const) expect(loudness(words), words).toBe(kind)
})
