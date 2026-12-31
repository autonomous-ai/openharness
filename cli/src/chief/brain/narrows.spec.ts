import { describe, expect, it } from 'vitest'
import { narrows, wantsAll } from './narrows.js'

const DRAFTS = 'Delete the 40 old drafts? There are 40 old drafts, and no copy of them. Delete them? Delete the 40 old drafts. Keep them.'
const BILL = 'Pay the printer bill? The printer bill is here, 80 dollars. Pay it? Pay the printer bill of 80 dollars. Leave it.'
const POST = 'Publish the new post? Clover can publish the new post now. Publish it? Publish the new post. Leave it as a draft.'

describe('what narrows the thing that was asked about', () => {
  it.each([
    'Only the ones from May.', 'Yes, but only the ones from May.', 'No, only the ones from June.', 'I mean the ones from June.', 'The ones from June.', 'Can we only take the ones from May?', 'I only want the ones from May gone.', "And not Dana's.", "Yes, but Erin's, not Dana's.",
    'Only the first two.', 'Just the first two.', 'Not the last one.', "Keep Dana's.", "Don't delete Dana's.", "Can you leave out Dana's?", 'Everything but the newest.', 'Half of them.', 'Not all of them.', 'Ten of them.', 'Three of them.', "Can we keep Dana's?", "Leave Dana's out.", 'The May ones.', 'What about Friday?', 'Tomorrow morning.', 'On Monday.', 'Yes, but on Monday.', 'Can it go on Monday?', 'Could you do that tomorrow?', 'Is Monday okay?', 'chỉ tháng năm thôi', 'Để mai.',
  ])('"%s"', (heard) => expect(narrows(heard, DRAFTS)).toBe(true))
  it.each(['Yes, but only 50 dollars.', 'No, 60.', '60 dollars.', 'Fifty.', 'Only fifty.', 'Half of it.', 'Pay half.', "It's 60, not 80.", 'Not more than 50.', 'At most 50.', 'Could it be 50 instead?', 'Make it 60.'])('a sum: "%s"', (heard) => expect(narrows(heard, BILL)).toBe(true))
  it.each(['To the testers only.', 'Only to the testers.', 'Yes, but not in Europe.', 'Only for the team.'])('whom it is for: "%s"', (heard) => expect(narrows(heard, POST)).toBe(true))
  it('"No, Erin\'s." does right behind what was read back', () => expect([narrows("No, Erin's.", DRAFTS, true), narrows('No, thanks.', DRAFTS, true), narrows('No, wait.', DRAFTS, true)]).toEqual([true, false, false]))
  it.each([
    "I'm not sure yet.", 'I just had lunch.', "That's not bad.", 'Not bad at all.', 'But who knows.', 'I only asked.', "I'm just thinking.", 'I was just talking to my wife.', 'It was just a test.', "I'm not home yet.", 'Why not, let me look first.', 'Just a second.', 'The last one was funny.', 'Dinner at 7.', 'Can we talk tomorrow?', 'Can we talk about it tomorrow?', 'What about lunch?', 'Leave it out.', 'Leave me out of it.', 'Could you do that today?', 'All good.', 'Everything is fine.', 'Every time.',
    'Good morning.', 'How old are they?', 'Yes.', 'No.', 'Yes, ask Harbor.', 'Ừ, bảo Sóng đi.', 'Yes, go ahead.', 'Do it.', 'Thanks.', 'No worries.', 'Not now.', 'Not yet.', 'Never mind.', 'What time is it?', 'Is Harbor done?', 'What is Pixel doing?', 'How is the weather today?', 'My boss is here.', 'Keep them.', 'Keep going.', 'Keep it up.', "Don't delete them.", 'Sorry, I was on the phone.', "It's late.", 'But it is late.', 'Just checking.', 'Only joking.', 'Not really.', 'Not at all.', 'Ok, sáu ảnh thôi.',
  ])('and "%s" narrows nothing', (heard) => expect([DRAFTS, BILL, POST].map((of) => narrows(heard, of))).toEqual([false, false, false]))
  it.each([
    'Did you watch the game last night?', 'I watched the game last night.', 'Tell me the date first.', 'Do the dishes first.', 'Was the first one any good?', 'Who was the last one there?', 'Did all of them come?', 'Is that the only one?', 'Is there only one?', 'The first bus was late.', 'I took the last bus.', 'The last time was better.', "That's the last one.",
    "That's the only one.", 'She took the blue one.', 'The one on TV was great.', 'I like the new ones.', 'Just one second.', 'Just one more thing.', 'The kids go first.', 'Did only half of them come?', 'Forty a month.', 'All day long.', 'At last.', 'First things first.', 'Which one is that?', 'Have you seen the new one?', 'The team won the last game.', 'Is the last train gone?', 'We had the big one for lunch.', 'My boss has to say that.', 'I had noodles for lunch.',
  ])('nor does "%s", said over lunch', (heard) => expect([DRAFTS, BILL, POST].map((of) => narrows(heard, of))).toEqual([false, false, false]))
  it.each(['No, keep it.', 'No, keep them.', 'No, too early.'])('"%s" is a no, right behind what was read back', (heard) => expect(narrows(heard, DRAFTS, true)).toBe(false))
  it.each(['Delete all of them.', 'Delete them all.', 'Yes, delete all 40.', 'Everything.', 'Delete everything.', 'All of them.', 'Xoá hết đi.'])('all of it: "%s"', (heard) => expect([wantsAll(heard), narrows(heard, DRAFTS)]).toEqual([true, false]))
  it.each(['All good.', 'All right.', 'Everything is fine.', 'Every time.', 'Everything but the newest.', "That's all.", 'All the best.', 'Is that all of them?', 'After all.', 'Not all of them.', 'Forget it all.', "Don't delete them all."])('and not: "%s"', (heard) => expect(wantsAll(heard)).toBe(false))
})
