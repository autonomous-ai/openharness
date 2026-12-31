import { expect, it } from 'vitest'
import { endingIn, endsBy, endSaid, endsUnasked } from './ending.js'

const back = (words: string, who = 'Garden', tongue: 'en' | 'vi' = 'en'): string => endSaid(words, who, tongue, [who]).replace(/^\[\w+\] /, '')

it.each([
  "Let's scrap this project.", 'cancel the project', 'No, just drop the whole garden project', 'I want to stop this project for now', 'Can you delete the entire project', 'shut this project down', "Let's call the whole thing off", 'delete everything', 'yes, scrap all of it',
  'Get rid of the project. It costs too much.', 'tell Garden to cancel the whole project', 'I think we should kill the project', 'delete Garden', 'the project was cancelled', 'take the garden site down', 'wipe the repo', 'drop the database', 'start over from scratch', 'no more work on this project',
  'Huỷ dự án này đi', 'thôi bỏ luôn cả dự án đi', 'Dừng dự án này lại nhé', 'xoá hết đi', 'bảo Garden huỷ dự án', 'không làm dự án này nữa',
])('"%s" ends all of it', (words) => { expect(endingIn(words, ['Garden'])).toBe('all') })

it.each(['kill it', 'cancel that', 'end this now', 'shut it down', 'call it off', 'no more work on this', "I don't want it any more", 'dẹp luôn', 'xoá đi', 'không làm nữa'])('"%s" may', (words) => { expect(endingIn(words)).toBe('it') })

it.each([
  'stop', 'tell Garden to stop', 'stop Garden', 'cancel the meeting', "don't cancel the project", 'never delete the project', "I don't want to scrap this project", 'should we cancel the project?', 'what if we cancel the project', 'who cancelled the project', 'finish the project', 'pause the project', 'hold the project',
  'start the project', 'delete the project page', "drop the project's old files", 'remove the photos of the project', 'remove the label from the project', 'drop everything and look at the login', 'delete everything in the old folder', 'delete all the old drafts', 'stop the server', 'delete the old site',
  'drop the whole last chapter', 'light green for the project', 'the project is fine', 'open it', 'keep the project', 'end the video with the logo', 'đừng huỷ dự án', 'có nên huỷ dự án không', 'dự án sao rồi', 'dừng lại', 'bỏ nhãn đi', 'bỏ dự án ra khỏi danh sách', 'xoá hết mấy bản nháp cũ', 'huỷ cuộc họp',
])('"%s" does not', (words) => { expect(endingIn(words, ['Garden'])).toBeUndefined() })

it('is said back with its name where that is all they said, else in their own words', () => {
  for (const [words, said] of [["Let's scrap this project.", 'Scrap the whole Garden project?'], ['cancel the garden project', 'Cancel the whole Garden project?'], ['right, get rid of the whole project', 'Get rid of the whole Garden project?']]) expect(back(words)).toBe(said)
  for (const [words, said] of [['Stop the project until Friday.', 'Shall I tell Garden: stop the project until Friday?'], ['wipe the repo', 'Shall I tell Garden: wipe the repo?'], ['Roll everything back.', 'Shall I tell Garden: roll everything back?']]) expect(back(words)).toBe(said)
  expect(back('cancel the project', 'the other Garden')).toBe('Shall I tell the other Garden: cancel the project?')
  expect(back('cancel the project', 'Garden project')).toBe('Cancel the whole Garden project?')
  expect(back('Huỷ dự án này đi', 'Garden', 'vi')).toBe('Huỷ cả dự án Garden, đúng không?')
})

const asks = (question: string, options: string[], yes?: number) => ({ question, spoken: question, options, yes })
it('is an answer as any other where the question is about just that', () => {
  for (const [question, options, words] of [
    ['Cancel the garden project?', ['Yes', 'No'], 'cancel the project'], ['Raise the prices, or cancel the project?', ['Raise them', 'Cancel the project'], 'scrap the whole project'], ['The project costs too much. Go on, or stop?', ['Go on', 'Stop it'], 'stop the project'],
    ['Should I cancel the whole project?', ['Yes, cancel it', 'No, go on'], 'cancel the project'], ['Dự án tốn quá. Làm tiếp hay huỷ?', ['Làm tiếp', 'Huỷ'], 'huỷ dự án đi'], ['The disk is full. Delete everything, or only the old ones?', ['Delete everything', 'Only the old ones'], 'delete everything'],
    ['Remove the old photos, or keep them?', ['Remove the old photos', 'Keep them'], 'delete them'],
    ['Delete the old photos?', ['Delete the old photos', 'No'], 'Sure, delete it all, it is tidier.'], ['Tôi muốn xóa các ảnh cũ. Xóa nhé?', ['Xóa các ảnh cũ.', 'Không'], 'Được, xóa hết cho gọn.'],
  ] as Array<[string, string[], string]>) expect(endsUnasked(words, asks(question, options)), question).toBe(false)
  for (const [question, options, words] of [
    ['Delete the old photos?', ['Delete the old photos', 'No'], 'Sure, delete everything.'], ['Xóa các ảnh cũ nhé?', ['Xóa các ảnh cũ.', 'Không'], 'Ừ, xóa hết dự án đi.'], ['Add the photos?', ['Add them', 'No'], 'Sure, delete it all.'],
    ['Add the garden tonight?', ['Yes, add it', 'No, later'], 'cancel the project'], ['Remove the old photos, or keep them?', ['Remove the old photos', 'Keep them'], 'scrap the project'], ['Go on with the prices, or stop here?', ['Go on', 'Stop here'], 'stop the project'], ['Dark green or light green?', ['Dark', 'Light'], 'kill it'],
  ] as Array<[string, string[], string]>) expect(endsUnasked(words, asks(question, options)), question).toBe(true)
  // For an order there is no question: "tell Garden to stop it" is theirs to give.
  expect([endsUnasked('kill it', undefined), endsUnasked('delete everything', undefined)]).toEqual([false, true])
})

it('ends nothing with a word for all of something alone', () => {
  const menu = asks('Print the new menu tomorrow at eight?', ['Yes, print it', 'No, wait with it'], 0)
  for (const words of ["She's the owner for all of the menus", 'Mia is the project of the summer', 'that is her project', 'Mia knows everything about it', 'the whole kitchen reads it', 'all of it is in the folder', 'cô ấy lo hết mấy cái menu', 'dự án đó của Mia']) expect(endsUnasked(words, menu), words).toBe(false)
  for (const words of ['nuke everything', 'everything', 'the whole project', 'axe all of it', 'bỏ hết đi']) expect(endsUnasked(words, menu), words).toBe(true)
})

it('is that option, however they put it, and with a time of theirs it is more than that', () => {
  const d = asks('Go on, or cancel the project?', ['Go on', 'Cancel the project'])
  for (const words of ["let's scrap this project", 'right, cancel the whole project', 'just drop the whole thing', 'huỷ dự án này đi']) expect(endsBy(d, words), words).toEqual({ option: 1, sure: true })
  for (const words of ['cancel the project tomorrow', 'go on', "don't cancel the project"]) expect(endsBy(d, words), words).toBeUndefined()
  expect(endsBy(asks('Cancel the garden project?', ['Yes', 'No'], 0), 'scrap the project')).toEqual({ option: 0, sure: true })
  expect(endsBy(asks('Add the photos?', ['Yes', 'No'], 0), 'scrap the project')).toBeUndefined()
})

it('an agent that is called as a part of it does not hide it', () => {
  for (const [words, name] of [['delete the main branch', 'main'], ['wipe the production database', 'production'], ['drop the database', 'database'], ['delete the repo', 'repo'], ['delete all of it', 'all']] as const) expect(endingIn(words, [name]), words).toBeDefined()
  expect(endingIn('tell Cut back plants to water the roses', ['cut back plants'])).toBeUndefined()
})
