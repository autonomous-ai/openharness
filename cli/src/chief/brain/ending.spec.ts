import { expect, it } from 'vitest'
import { endingIn, endsBy, endSaid, offersToEnd } from './ending.js'

const back = (words: string, who = 'Garden'): string | undefined => { const ending = endingIn(words); return ending && endSaid(ending, who) }

it.each([
  ["Let's scrap this project.", 'Scrap the whole Garden project?'], ['cancel the project', 'Cancel the whole Garden project?'], ['No, just drop the whole garden project', 'Drop the whole Garden project?'],
  ['I want to stop this project for now', 'Stop the whole Garden project for now?'], ['Stop the project until Friday, please.', 'Stop the whole Garden project until friday?'], ['Can you delete the entire project', 'Delete the whole Garden project?'],
  ['shut this project down', 'Shut down the whole Garden project?'], ["Let's call the whole thing off", 'For Garden: call off the whole thing?'], ['delete everything', 'For Garden: delete everything?'], ['yes, scrap all of it', 'For Garden: scrap all of it?'],
  ['Get rid of the project. It costs too much.', 'Get rid of the whole Garden project?'], ['tell Garden to cancel the whole project', 'Cancel the whole Garden project?'], ['I think we should kill the project', 'Kill the whole Garden project?'],
  ['Huỷ dự án này đi', 'Huỷ cả dự án Garden, đúng không?'], ['thôi bỏ luôn cả dự án đi', 'Bỏ cả dự án Garden, đúng không?'], ['Dừng dự án này lại nhé', 'Dừng cả dự án Garden, đúng không?'], ['xoá hết đi', 'Garden: xoá hết, đúng không?'], ['bảo Garden huỷ dự án', 'Huỷ cả dự án Garden, đúng không?'],
])('"%s" ends a whole project, and is said back: "%s"', (words, said) => { expect(back(words)?.replace(/^\[\w+\] /, '')).toBe(said) })

it.each([
  'cancel it', 'cancel that', 'stop', 'tell Garden to stop', 'cancel the meeting', "don't cancel the project", 'never delete the project', "I don't want to scrap this project", 'should we cancel the project?', 'what if we cancel the project', 'who cancelled the project',
  'the project was cancelled', 'finish the project', 'pause the project', 'hold the project', 'start the project', 'delete the project page', "drop the project's old files", 'remove the photos of the project', 'remove the label from the project', 'drop everything and look at the login',
  'delete everything in the old folder', 'the project is fine', 'open it', 'keep the project', 'đừng huỷ dự án', 'có nên huỷ dự án không', 'dự án sao rồi', 'dừng lại', 'bỏ nhãn đi', 'bỏ dự án ra khỏi danh sách', 'xoá hết mấy bản nháp cũ', 'huỷ cuộc họp',
])('"%s" does not', (words) => { expect(endingIn(words)).toBeUndefined() })

it('has a name of any kind in it, as it is spoken', () => {
  expect(back('cancel the project', 'the other Garden')).toBe('[curious] For the other Garden: cancel the whole project?')
  expect(back('cancel the project', 'Garden project')).toBe('[curious] Cancel the whole Garden project?')
})

it('is an answer as any other where the question is about just that', () => {
  const asks = (question: string, options: string[]): boolean => offersToEnd({ question, spoken: question, options })
  for (const [question, options] of [
    ['Cancel the garden project?', ['Yes', 'No']], ['Raise the prices, or cancel the project?', ['Raise them', 'Cancel the project']], ['The project costs too much. Go on, or stop?', ['Go on', 'Stop it']],
    ['Should I cancel the whole project?', ['Yes, cancel it', 'No, go on']], ['Dự án tốn quá. Làm tiếp hay huỷ?', ['Làm tiếp', 'Huỷ']], ['The disk is full. Delete everything, or only the old ones?', ['Delete everything', 'Only the old ones']],
  ] as Array<[string, string[]]>) expect(asks(question, options), question).toBe(true)
  for (const [question, options] of [
    ['Add the garden tonight?', ['Yes, add it', 'No, later']], ['Remove the old photos, or keep them?', ['Remove the old photos', 'Keep them']], ['Go on with the prices, or stop here?', ['Go on', 'Stop here']],
  ] as Array<[string, string[]]>) expect(asks(question, options), question).toBe(false)
})

it('is that option, however they put it, and with a time of theirs it is more than that', () => {
  const d = { question: 'Go on, or cancel the project?', spoken: 'It costs too much. Go on, or cancel the project?', options: ['Go on', 'Cancel the project'] }
  for (const words of ["let's scrap this project", 'right, cancel the whole project', 'just drop the whole thing', 'huỷ dự án này đi']) expect(endsBy(d, words), words).toEqual({ option: 1, sure: true })
  for (const words of ['cancel the project tomorrow', 'go on', 'cancel it', "don't cancel the project"]) expect(endsBy(d, words), words).toBeUndefined()
  expect(endsBy({ question: 'Cancel the garden project?', spoken: 'Cancel the garden project?', options: ['Yes', 'No'], yes: 0 }, 'scrap the project')).toEqual({ option: 0, sure: true })
  expect(endsBy({ question: 'Add the photos?', spoken: 'Add the photos?', options: ['Yes', 'No'], yes: 0 }, 'scrap the project')).toBeUndefined()
})
