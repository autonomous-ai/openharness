import { describe, expect, it } from 'vitest'
import { isWithAnother, leavesAsIs } from './anew.js'

describe('what an open question asks for is with another agent only where that very thing went there', () => {
  const went = (words: string) => ({ past: [{ t: 't', sent: [{ ok: true, went: words }] }] })
  const DELETE = { id: 'd', question: 'Delete them?', options: ['Delete the forty doubles.', 'Keep the doubles.'], yes: 0 }
  it.each([
    [DELETE, 'Delete the forty doubles.', true],
    [{ id: 'd', question: 'Make the buttons round?', options: ['Yes', 'No'], yes: 0 }, 'Make the buttons round.', true],
    [{ id: 'd', question: 'Delete them?', options: ['Keep the doubles.', 'Delete the forty doubles.'], yes: 1 }, 'Delete the forty doubles.', true],
    [{ id: 'd', question: 'Delete them?', options: ['Keep the doubles.', 'Delete the forty doubles.'], yes: 1 }, 'Keep the doubles.', false],
    // The same verb, and another thing: the yes was swallowed (2027-01-01).
    [DELETE, 'Delete the old drafts.', false],
    [{ id: 'd', question: 'Pay them?', options: ['Yes', 'No'], yes: 0 }, 'Pay the printer.', false],
    [{ id: 'd', question: 'Xóa nhé?', options: ['Có, xóa đi', 'Không'], yes: 0 }, 'Xóa mấy bản nháp cũ.', false],
    // Asked about it, and given nothing.
    [DELETE, 'How to delete the forty doubles.', false],
    [DELETE, 'Whether to delete the forty doubles.', false],
    [DELETE, 'Can you delete the forty doubles later?', false],
    [{ id: 'd', question: 'Xoá nhé?', options: ['Xoá bốn mươi dòng trùng.', 'Giữ'], yes: 0 }, 'Làm sao xoá bốn mươi dòng trùng.', false],
  ])('%j, and "%s" went: %s', (open, words, is) => { expect(isWithAnother(open, went(words))).toBe(is) })
})

describe('what Chief said last, and a plain yes behind it', () => {
  const DELETE = { id: 'd', question: 'Delete the 9 old folders?', spoken: 'Delete the 9 old folders?', options: ['Delete them', 'Keep them'], yes: 0 }, BLUE = { id: 'd', question: 'Make the header blue?', spoken: 'Make the header blue?', options: ['Make it blue', 'No'], yes: 0 }, XOA = { id: 'd', question: 'Xoá 9 thư mục cũ nhé?', spoken: 'Xoá 9 thư mục cũ nhé?', options: ['Xoá đi', 'Giữ lại'], yes: 0 }
  // It asks for just that yes, or tells of something else: "Make it blue" had been put off for an hour by it (2027-01-02).
  const GOES = ['Nothing gets deleted until you say so.', "It isn't paid until you say yes.", "Otter won't delete them until you agree.", 'They stay until you decide.', 'They stay where they are until you say so.', 'It stays as it is until you tell me.', "I'll keep them until you say so.", "I'll keep them on my list until you decide.", "I'll leave that to you.", "I'll leave it up to you.", 'I leave that decision to you.',
    "I'll keep it short: nine folders, two years old.", "I'll keep it brief.", "I'll keep an eye on it.", "I'll keep you posted.", "I'll keep that in mind.", 'Otter can wait for it.', 'It can wait for your yes.', 'Nothing was paid today.', 'None of them was sent first.', 'Nothing has been deleted yet.', 'Nothing gets deleted, not until you say so.', 'Nothing gets deleted until you approve.', 'Nothing gets deleted until I hear from you.']
  const ĐI = ['Anh chưa nói thì chưa xóa cái nào cả.', 'Chưa nói thì chưa xóa cái nào cả.', 'Nó vẫn để đó chờ anh.', 'Chưa xóa đâu, anh ừ thì mới xóa.', 'Chưa xóa đâu, ừ thì mới xóa.', 'Khi nào anh bảo thì mới xóa, giờ cứ để đó.', 'Em để anh quyết.', 'Chưa gật thì chưa xóa gì cả.', 'Nó vẫn để đó tới khi anh chốt.', 'Không xóa gì nếu anh chưa đồng ý.']
  it.each([...GOES.flatMap((said) => [[said, DELETE], [said, BLUE]] as const), ...ĐI.map((said) => [said, XOA] as const)])('"%s" leaves nothing as it is', (said, open) => { expect(leavesAsIs(said, open)).toBe(false) })
  const STAYS = ['Then they stay for now.', 'Okay, it can wait.', "I'll leave it for now.", 'Nothing gets deleted for now.', "I'll keep them until tonight, then.", 'They stay until you are back, then.', 'We leave it until tomorrow.', 'Then nothing gets deleted today.', "Then it stays for now, and I'll keep you posted.", 'They stay for now, unless you change your mind.', "I'll leave it until your trip is over.", 'Nothing was changed, so it stays as it is for now.', "I'll keep the folders question warm for later.", "I'll keep them for later."], Ở = ['Vậy tạm giữ lại.', 'Vậy chưa xóa cái nào cả.', 'Vậy cứ để đó đã.', 'Vậy cứ để yên, mai tính.', 'Vậy để lại tới mai.']
  it.each([...STAYS.map((said) => [said, DELETE] as const), ...Ở.map((said) => [said, XOA] as const)])('"%s" does', (said, open) => { expect(leavesAsIs(said, open)).toBe(true) })
})
