import { describe, expect, it } from 'vitest'
import type { ChiefAgent, Decision } from '../types.js'
import { forWhom, type Stood, withoutMachines } from './room.js'

const agents = ['Shelf', 'Porch', 'Kettle', 'Marble PM', 'Shop planner', 'Pumps'].map((name): ChiefAgent => ({ id: name, machine: 'm', machineName: 'Desk', name, engine: 'Claude Code', folder: `/work/${name}`, state: 'idle', last: 1, answered: 0, person: 0, personAt: '', at: '' }))
const waits = ['Phone prices', 'Button size', 'Menu layout'].map((topic, i) => ({ id: `d${i}`, topic, agent: agents[i].name }))
/** Nothing was asked: Chief has said something, and hears the room for a while. */
const QUIET: Stood = { agents, waits, before: 'Shelf has the new list.' }
const asked: Pick<Decision, 'options' | 'spoken' | 'question'> = { options: ['Print it on thick paper', 'Keep the thin one'], question: 'Which paper for the menu?', spoken: 'The menu is ready. Print it on thick paper, or keep the thin one?' }
const ASKED: Stood = { agents, waits, asked, before: asked.spoken }
const to = (heard: string, stood = QUIET): string => forWhom(heard, stood).to

/** Said in an office, made up: to each other, on the phone, by a device that talks. */
const ROOM = [
  "it's right here, on your desk", 'the keys are in the top drawer', 'partly cloudy with a high of thirty one', 'there is a forty percent chance of rain this afternoon', 'do you want noodles or rice today', 'who took my coffee', 'hello yes this is Robert speaking', 'could you put me through to Robert', 'half past three', "it's ten to nine", 'Peter, did you lock the door', 'hey guys the pizza is here',
  'turn left in two hundred meters', 'now playing your morning mix', 'you have arrived at your destination', 'and then he goes and the', 'the one over there next to the plant', 'happy birthday Anna', 'my wife is picking up the kids', "close the window please it's cold", 'did you watch the game last night', 'traffic was terrible this morning', "I'll call you back, you're breaking up", 'is there any milk left in the fridge',
  'your parcel is at the reception', 'the taxi is here', 'that movie was so boring', 'nice shirt', 'bless you', 'thanks for the lift', 'could somebody open the door', 'hello is that the dentist', 'the elevator is broken', 'have you seen my glasses',
  'trời sắp mưa rồi', 'hôm nay ba mươi hai độ, nắng nóng', 'trưa nay ăn gì', 'ai uống cà phê không', 'anh Tuấn ơi có khách', 'chìa khoá trên bàn kìa', 'để anh gọi lại sau nha chị', 'alo dạ em nghe chị ơi', 'mẹ ơi con về rồi', 'ba giờ rưỡi', 'cái này để ở đằng kia', 'kẹt xe quá trời', 'đóng cửa giùm cái lạnh quá', 'cuối tuần đi đá banh không', 'máy lạnh hư rồi', 'quán bún dưới nhà ngon lắm', 'anh Minh ơi xuống nhận hàng', 'ai để xe trước cửa vậy', 'mua giùm ly trà đá', 'em mới cắt tóc hả', 'hôm qua đi coi phim vui ghê',
]
/** Said to Chief, or it may be: silence would be wrong. */
const OURS = [
  'how is Shelf doing', 'tell Porch to stop until tomorrow', "what's waiting", 'chief are you there', 'hey chief', "sorry I didn't catch that", 'can you hear me', 'the phone prices', 'button size first', 'what did you say', 'say that again', 'next', 'louder', 'thanks', "that's all", 'why does it need me', 'show me what changed', 'what is new', 'is the beta ready', 'how are the tests', 'did the build pass', 'which agent is stuck', 'Marble PM', 'ask Kettle about the rain numbers', 'did Pumps finish', 'what about the menu',
  // What they do meanwhile, and what is to be done.
  "I'm going to lunch, do the rest without me", "I'm hungry, make it quick", "I'm in the car, read it to me", "it's raining here so I'm late, tell Porch to wait", 'anh đi ăn đây, làm tiếp đi', 'đang lái xe, đọc cho anh nghe',
  'đang có gì chờ', 'Shelf sao rồi', 'bảo Porch dừng lại', 'chief ơi', 'nói lại đi', 'có gì mới không', 'test qua chưa', 'giải thích thêm', 'con Kettle xong chưa', 'giá điện thoại sao rồi', 'to lên',
]
const ANSWERS = ['yes', 'no', 'the second one', 'thick paper', 'keep the thin one', 'the thin one please', 'both', 'not now', 'tomorrow at nine', 'hold off until Monday', 'I like the first one more', 'print it', 'what does it cost', 'mm-hmm', "I don't know", 'whatever you think', 'use the thick paper but only for the menu', 'cái thứ hai đi', 'để mai', 'chưa', 'giấy dày đi', 'ừ']

describe('words in the room', () => {
  it.each(ROOM)('"%s" is not to Chief', (heard) => { expect(forWhom(heard, QUIET)).toMatchObject({ to: 'room', why: expect.stringMatching(/\w/) }) })
  it.each(ROOM)('"%s" is not to Chief either while a question is open', (heard) => { expect(to(heard, ASKED)).not.toBe('chief') })
  it('nor has the model any of it that only a phone, a device or the room itself says', () => {
    for (const heard of ["it's right here, on your desk", 'partly cloudy with a high of thirty one', 'could you put me through to Robert', 'turn left in two hundred meters', 'now playing your morning mix', 'the one over there next to the plant', "close the window please it's cold", 'trời sắp mưa rồi', 'alo dạ em nghe chị ơi']) expect(to(heard, ASKED), heard).toBe('room')
  })
  it('a meal, a time or somebody at home may be the answer to what they were asked: the model has it, and nobody is met with silence', () => {
    const up: Stood = { ...ASKED, asked: { options: ['Tonight', 'On Monday'], question: 'When should they go up?', spoken: 'The new prices are in. When should they go up?' }, before: 'The new prices are in. When should they go up?' }
    for (const heard of ['at lunch', 'on the weekend', 'Sunday after breakfast', 'when the kids are asleep', 'my wife says no', 'ask my boss first', 'when traffic is low', 'when I am back from lunch', 'cuối tuần này', 'ăn trưa xong đã', 'hỏi vợ anh đã']) for (const stood of [up, ASKED]) expect(to(heard, stood), heard).not.toBe('room')
    for (const heard of ['at 5', "at five o'clock", 'around ten']) for (const stood of [up, ASKED]) expect(to(heard, stood), heard).not.toBe('room')
  })
  it('how a sentence begins is nobody\'s name: "Hmm, I have to think" was taken for words to somebody called Hmm, and met with silence', () => {
    for (const first of ['Hmm', 'Um', 'Uh', 'Er', 'Ah', 'Ugh', 'Honestly', 'Personally', 'Both', 'Whatever', 'Ừm', 'Ờ']) for (const rest of ["I don't know.", 'I have to think about it.', 'my wife would know.']) expect(to(`${first}, ${rest}`, ASKED), first).not.toBe('room')
    for (const heard of ['Hmm, I have to think about it.', 'Um, let me see.']) expect(to(heard), heard).not.toBe('room')
    for (const heard of ['Peter, did you lock the door', 'Anna, are you coming to lunch']) for (const stood of [QUIET, ASKED]) expect(to(heard, stood), heard).toBe('room')
  })
  it('who is called by name is not Chief, with a question before them as well', () => {
    for (const heard of ['Anna, dinner is ready', 'Tom, your taxi is here', 'Anna, the kids are here', "Anna, it's for you", 'Tom, I am coming', 'Anna, wait for me', 'Anna, come down please', 'Anna, that looks nice', 'Minh, xuống đây', 'anh Minh ơi xuống nhận hàng', 'chị Lan ơi có khách'])
      for (const stood of [QUIET, ASKED]) expect(to(heard, stood), heard).toBe('room')
    // What is an answer whoever it is said to, is heard: a first word before a comma is more often no name.
    for (const heard of ["Frankly, I don't know", 'Seriously, you decide', 'Hmm, tonight']) expect(to(heard, ASKED), heard).not.toBe('room')
  })
  // "Đúng, mở đi.", right after Chief's question: every first word that was in no English list was a name, and theirs got silence (2026-12-30).
  it('a word that names nothing, or says yes, no or "good" by itself, is nobody\'s name in either language', () => {
    for (const first of ['Đúng', 'Rồi', 'Được', 'Tốt', 'Tuyệt', 'Hay', 'Chuẩn', 'Thôi', 'Còn', 'Exactly', 'Excellent', 'Still', 'Agreed']) {
      for (const rest of ['mở đi.', 'để tối nay.', 'that is too early.']) expect(to(`${first}, ${rest}`, ASKED), first).not.toBe('room')
    }
  })
  it('any other first word before a comma may be a name, and is for the model to tell; who is called as one calls somebody is the room\'s', () => {
    const isLoose = (heard: string): boolean | undefined => forWhom(heard, ASKED).isLoose
    for (const heard of ['Anna, wait for me', 'Chắc, anh thấy hơi sớm.', 'Obviously, that is too early.']) expect([to(heard, ASKED), isLoose(heard)], heard).toEqual(['room', true])
    for (const heard of ['Anna, dinner is ready', 'anh Minh ơi xuống đây']) expect([to(heard, ASKED), isLoose(heard)], heard).toEqual(['room', undefined])
  })
  it('what they ask beside it is asked of Chief', () => {
    for (const heard of ['I was at lunch, what is new', 'the traffic was bad, what did I miss', 'I had lunch, go on']) expect(to(heard), heard).not.toBe('room')
  })
  it.each(OURS)('"%s" is never the room\'s', (heard) => { for (const stood of [QUIET, ASKED]) expect(forWhom(heard, stood).to, forWhom(heard, stood).why).not.toBe('room') })
  it.each(ANSWERS)('"%s" is to Chief, after its question', (heard) => { expect(to(heard, ASKED)).toBe('chief') })
})

describe('what it goes by', () => {
  it('is no answer for being short', () => {
    for (const heard of ['nice shirt', 'you look tired', 'mind the step', 'the taxi is here', 'do you take cards', 'bên ngoài ồn quá']) expect(to(heard, ASKED), heard).not.toBe('chief')
    for (const heard of ['start over', 'wait what', 'who asked for that', 'is it done', 'which one is faster', 'do it tonight', 'nói ngắn thôi', 'bỏ cái đó đi', 'chờ anh xem đã']) expect(to(heard, ASKED), heard).toBe('chief')
  })
  it('is for Chief where it is an order for an agent, a topic that waits, or says its name', () => {
    for (const heard of ['tell Porch to stop until tomorrow', 'phone prices', "let's do the button size", 'hey chief', 'chief, what is new', "what's waiting", 'how is Shelf doing', 'bảo Porch dừng lại']) expect(to(heard), heard).toBe('chief')
  })
  it('is what was asked: a place, a time or a number answers where, when and how many', () => {
    const after = (before: string): Stood => ({ ...QUIET, before })
    expect(to('at the door', after('Where should the sign go?'))).toBe('chief')
    expect(to('half past three', after('When should it open?'))).toBe('chief')
    expect(to('three', after('How many colours?'))).toBe('chief')
    expect(to('half past three', after('The sign is up.'))).toBe('room')
  })
  it('knows a topic of theirs, whatever it is about', () => {
    const food: Stood = { ...QUIET, waits: [...waits, { id: 'd9', topic: 'Lunch menu', agent: 'Porch' }, { id: 'd8', topic: 'Weather widget', agent: 'Kettle' }] }
    for (const heard of ['the lunch menu', 'what about lunch', 'the weather widget is too big', 'make the rain blue in the weather widget']) expect(to(heard, food), heard).not.toBe('room')
    for (const heard of ['did you have lunch', 'is it going to rain']) expect(to(heard), heard).toBe('room')
  })
  it('leaves to the model what may be either', () => {
    for (const heard of ['the meeting about the release is at three', 'send me the file', 'can you open it', 'that is too expensive', 'I think the blue one is better', 'did you push the branch', 'gửi cho anh cái đó', 'cái này đẹp hơn']) expect(to(heard), heard).toBe('unsure')
    // An agent works on what they speak of.
    expect(to('how much rain fell in the garden', { ...QUIET, isNear: true })).toBe('unsure')
  })
  it('gives its reason', () => {
    expect(forWhom('there is a chance of rain today', QUIET).why).toBe('it speaks of the weather, and names nothing of theirs')
    expect(forWhom('tell Porch to stop', QUIET).why).toBe('it is an order for an agent of theirs')
    expect(forWhom('can you open it', QUIET).why).toBe('nothing in it tells')
  })
})

/** At the owner's desk a lamp that listens as well answered "Got a minute?" with these, and was taken for them (2026-12-30). */
describe('what a lamp or a speaker says that cannot answer', () => {
  it.each([
    "Sorry. I couldn't answer that. Could you ask me again?", "Sorry, I couldn't answer that.", "I couldn't answer that. Could", "Sorry, I'm going to be slower just now.",
    "Sorry, I can't reach the internet right now. I'll be back soon.", "Sorry, I'm having trouble thinking right now. Give me a moment.", 'Hello! How can I help you today?', "Here's what I found on the web.",
    'Xin lỗi, giờ mình không kết nối được internet. Mình sẽ quay lại sớm thôi.', 'Xin lỗi, mình đang hơi chậm một chút. Đợi mình một chút nhé.', 'Xin lỗi, mình vừa gặp trục trặc khi trả lời. Bạn hỏi lại mình nhé.',
  ])('is nobody\'s: "%s"', (words) => { expect(withoutMachines(words)).toBe('') })
  it.each([
    ["Open it tonight. Sorry, I couldn't answer that. Could you ask me again?", 'Open it tonight.'],
    ["Sorry. I couldn't answer that. Could you ask me again? The green one, please.", 'The green one, please.'],
    ['Use the short title. Xin lỗi, mình đang hơi chậm một chút.', 'Use the short title.'],
  ])('and leaves what they said before it or after: "%s"', (words, theirs) => { expect(withoutMachines(words)).toBe(theirs) })
  it.each([
    'Sorry, say that again?', "Sorry, I didn't catch that. Which one passes?", "I can't answer that now, ask Kim.", 'Could you ask me again tomorrow?', 'Give me a moment.', "Sorry, I meant the blue one.", 'Try again.',
    "I can't reach the internet on this laptop, look into it.", "It's slow right now. Find out why.", 'The page is having trouble loading.', 'How can I help you with the page?', 'Mình không kết nối được máy in, xem giúp nhé.', 'Đợi mình một chút.', 'Yes', '',
  ])('and a person says: "%s"', (words) => { expect(withoutMachines(words)).toBe(words) })
})
