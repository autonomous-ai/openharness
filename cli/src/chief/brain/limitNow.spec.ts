import { describe, expect, it } from 'vitest'
import { limitNow } from './limitNow.js'

const DRAFTS = 'Delete the 40 old drafts? There are 40 old drafts. Delete them? Delete the 40 old drafts. Keep them.', BILL = 'Pay the printer bill? It is 80 dollars. Pay it? Pay the printer bill of 80 dollars. Leave it.'
const MAY = 'Yes, but only the ones from May', FIFTY = 'Yes, but only 50 dollars'

describe('the limit they have now', () => {
  it.each([
    [MAY, 'And June.', 'Yes, but only the ones from May and June'], [MAY, 'June too.', 'Yes, but only the ones from May and June'], [MAY, 'And the ones from June.', 'Yes, but only the ones from May and June'], ["Yes, but only Dana's", "Erin's too.", "Yes, but only Dana's and Erin's"],
    ["Yes, but only Dana's", 'And Erin.', "Yes, but only Dana's and Erin's"], ['Yes, but on Monday', 'And on Tuesday.', 'Yes, but on Monday and Tuesday'], [MAY, 'And the first two.', 'Yes, but only the ones from May, and the first two'], ['Có, nhưng chỉ tháng năm', 'Tháng sáu nữa.', 'Có, nhưng chỉ tháng năm và tháng sáu'],
  ])('one more is put to it: "%s", and then "%s"', (was, heard, now) => expect(limitNow(was, heard, DRAFTS, true)).toBe(now))
  it.each([
    ['Yes, but only the ones from May, on Monday', 'No, June.', 'Yes, but only the ones from June, on Monday'], ['Yes, but only the ones from May, on Monday', 'No, Tuesday.', 'Yes, but only the ones from May, on Tuesday'], ['Yes, but on Monday', 'No, tomorrow.', 'Yes, but tomorrow'],
    ['Publish the shop page, but hide the prices', 'Yes, but only for members.', 'Publish the shop page, but hide the prices, only for members'], [MAY, "Shouldn't Dana's stay?", "Yes, but only the ones from May, keep Dana's"], ['Yes', "Shouldn't the wedding stay?", 'Yes, keep the wedding'], ['Có', 'Mấy dòng cũ thôi.', 'Có, nhưng mấy dòng cũ thôi'],
  ])('nothing else of it is lost: "%s", and then "%s"', (was, heard, now) => expect(limitNow(was, heard, DRAFTS, was !== 'Yes' && was !== 'Có')).toBe(now))
  it.each([[FIFTY, 'All of it.', 'Yes, all of it'], [FIFTY, 'No, only half.', 'Yes, but only half'], [FIFTY, 'No, 60 on Monday.', undefined], [MAY, 'My wife took the last one.', undefined], [MAY, 'Take the red one.', undefined]])('"%s", and then "%s": %s', (was, heard, now) => expect(limitNow(was, heard, was === FIFTY ? BILL : DRAFTS, true)).toBe(now))
  it.each([
    [MAY, 'No, June.', 'Yes, but only the ones from June'], [MAY, 'June.', 'Yes, but only the ones from June'], [MAY, 'I mean June.', 'Yes, but only the ones from June'], [MAY, 'Sorry, June.', 'Yes, but only the ones from June'], [MAY, 'No, only the ones from June.', 'Yes, but only the ones from June'],
    [MAY, 'Only the ones from June.', 'Yes, but only the ones from June'], [MAY, 'Yes, but only the ones from June.', 'Yes, but only the ones from June'], [MAY, "No, Dana's.", "Yes, but only Dana's"], [MAY, 'No, the first two.', 'Yes, but only the first two'], [MAY, "No, all but Dana's.", "Yes, all but Dana's"],
    [FIFTY, 'No, 60.', 'Yes, but only 60 dollars'], [FIFTY, 'No, 60 dollars.', 'Yes, but only 60 dollars'], [FIFTY, 'No, sixty.', 'Yes, but only sixty dollars'], [FIFTY, '60.', 'Yes, but only 60 dollars'], [FIFTY, 'No, 60 euros.', 'Yes, but only 60 euros'], [FIFTY, 'Make it 60.', 'Yes, but only 60 dollars'],
    ['Yes, but on Monday', 'No, Tuesday.', 'Yes, but on Tuesday'], ['Yes, but on Monday', 'No, on Tuesday.', 'Yes, but on Tuesday'], ["Yes, but only Erin's", "No, Dana's.", "Yes, but only Dana's"], ['Có, nhưng chỉ tháng năm', 'Không, tháng sáu.', 'Có, nhưng chỉ tháng sáu'], ['Có, nhưng chỉ tháng năm', 'Mấy tấm mờ thôi.', 'Có, nhưng mấy tấm mờ thôi'],
    ['Delete the forty doubles., only the ones from May', 'No, June.', 'Delete the forty doubles, only the ones from June'], ['Delete the ones from May', 'No, June.', 'Delete the ones from June'],
  ])('"%s", and then "%s"', (was, heard, now) => expect(limitNow(was, heard, was === FIFTY ? BILL : DRAFTS, true)).toBe(now))
  it.each([
    [MAY, "Keep Dana's.", "Yes, but only the ones from May, keep Dana's"], [MAY, 'No, not the last one.', 'Yes, but only the ones from May, not the last one'], [MAY, 'No, on Monday.', 'Yes, but only the ones from May, on Monday'], ['Yes, but on Monday', 'Only the ones from May.', 'Yes, but on Monday, only the ones from May'],
    ["Yes, but only the ones from May, keep Dana's", 'No, June.', "Yes, but only the ones from June, keep Dana's"], [MAY, 'Only the ones from May.', MAY],
  ])('what is of another kind stands beside it: "%s", and then "%s"', (was, heard, now) => expect(limitNow(was, heard, DRAFTS, true)).toBe(now))
  it.each([["All but Dana's.", "Yes, all but Dana's"], ['Only the first two.', 'Yes, but only the first two'], ["Keep Dana's.", "Yes, keep Dana's"], ['The May ones.', 'Yes, but only the May ones'], ['Maybe only the first ten.', 'Yes, but only the first ten'], ["Tell them to keep Dana's.", "Yes, keep Dana's"], ['Tell Otter only the first two.', 'Yes, but only the first two'], ['I only want the ones from May gone.', 'I only want the ones from May gone'], ['You can only delete the old ones.', 'You can only delete the old ones'], ['The wedding stays.', 'the wedding stays'], ['Maybe leave the newest.', 'Yes, leave the newest']])('nothing had limited it yet: "%s"', (heard, now) => expect(limitNow('Yes', heard, DRAFTS)).toBe(now))
  it.each([['Yes, but without the video', 'No, with the video.'], [MAY, 'No, keep the ones from May.'], [MAY, 'No, not the ones from May.']])('nor is its contrary put behind it: "%s", and then "%s"', (was, heard) => expect(limitNow(was, heard, DRAFTS, true)).toBeUndefined())
  it.each(['No.', 'Yes.', 'No, thanks.', 'No, wait.', 'No, leave them.', 'I just had lunch.', 'What time is it?', 'Can it go on Monday?', "No, she's here.", 'My boss is here.', 'All good.', 'No, I said June already to him.'])('and "%s" is none', (heard) => expect(limitNow(MAY, heard, DRAFTS, true)).toBeUndefined())
})
