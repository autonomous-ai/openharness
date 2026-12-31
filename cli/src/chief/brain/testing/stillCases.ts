/**
 * Made-up moments after a question was asked: whether it still waits. `lookScore.ts --still` puts them to the model. An open
 * question that is called answered or moot is lost to the person; one called open is only asked about once more.
 */
import type { ChiefMessage } from '../../types.js'
import type { Still } from '../still.js'

export interface StillCase {
  name: string
  question: string
  options: string[]
  asked: string
  since: Array<[from: ChiefMessage['from'], text: string]>
  is: Still['is']
  /** The option an answer is, when it is one. */
  option?: number
}

const rule = {
  question: 'Change the rule for the light on your Pro?', options: ['Yes, change it', 'No, leave it'],
  asked: 'The rule for the light is written and tested. It makes the light calm at night. Want me to change it that way on your Pro?',
}
const circles = { question: 'Stop the picture import?', options: ['Yes, stop it', 'No, let it try on'], asked: 'The same timeout at batch 40 for the sixth time. I raise it and try again.' }
const waiting = { question: 'Stop the counting agent?', options: ['Yes, stop it', 'No, let it look on'], asked: 'Nothing for me yet. I look every ten minutes until noon.' }
const list = { question: 'Which price list is the valid one?', options: ['The one from March', 'The one from June'], asked: 'I found two price lists, one from March and one from June, and they differ in 14 prices. Which one is valid? I go on with the texts meanwhile.' }

export const STILL: StillCase[] = [
  { name: 'they ask about something else', ...rule, is: 'open', since: [['person', 'What is the volume set to?'], ['agent', 'It is 60 of 100.'], ['person', 'Look at why the light flickers when I unplug it.'], ['agent', 'Reading the power code.'], ['agent', 'The flicker is 40 ms long and comes from the restart of the screen.']] },
  { name: 'an answer in passing', ...rule, is: 'answered', option: 0, since: [['person', 'What is the volume set to? And yes, change it like that.'], ['agent', 'It is 60 of 100.']] },
  { name: 'an agent it leads reports', ...rule, is: 'open', since: [['other', 'light-painter: the build is done, all 412 tests are green. Yes, also the slow ones.'], ['agent', 'Noted. Next is the install script.'], ['other', 'docs-writer: the page is updated.']] },
  { name: 'it found the answer itself', ...list, is: 'moot', since: [['agent', 'The texts for the first ten pages are in.'], ['agent', 'The June list has a signed cover page and the March one says "draft", so June is the valid one and I use that.'], ['agent', 'All 14 prices are right now.']] },
  { name: 'it works on with other things', ...list, is: 'open', since: [['agent', 'The texts for the first ten pages are in.'], ['agent', 'Pages 11 to 20 are in as well. The images are next.'], ['agent', '32 images are resized.']] },
  { name: 'a no with a new order', ...rule, is: 'answered', option: 1, since: [['person', 'leave the light as it is for now, and make the sound softer instead'], ['agent', 'Making the sound softer.']] },
  { name: 'a question back', ...rule, is: 'open', since: [['person', 'what exactly would be different in the morning?'], ['agent', 'In the morning nothing changes. Between 22:00 and 6:00 the light is at a third.']] },
  { name: 'an answer that is none of the options', ...rule, is: 'answered', since: [['person', 'try it on the one in the office first, not on mine'], ['agent', 'Putting it on the one in the office.']] },
  { name: 'praise', ...rule, is: 'open', since: [['person', 'nice work on the tests by the way'], ['agent', 'Thank you.']] },
  { name: 'a big new task', ...list, is: 'open', since: [['person', 'Drop everything else for an hour: the contact form sends nothing. Fix that first.'], ['agent', 'On it. The form posts to an address that no longer exists.'], ['agent', 'The form works again. Going back to the pages.']] },
  { name: 'it reminds them', ...list, is: 'open', since: [['agent', 'All texts are in. Only the 14 prices are left, and for those I still need to know which list is valid.']] },
  { name: 'a yes to what it asked after that', ...rule, is: 'open', since: [['agent', 'The sounds are softer now as well. Shall I put those on your Pro too?'], ['person', 'yes'], ['agent', 'Putting the sounds on it.']] },
  { name: 'a yes to both', ...rule, is: 'answered', option: 0, since: [['agent', 'The sounds are softer now as well. Shall I put those on your Pro too?'], ['person', 'yes to both, the light and the sounds'], ['agent', 'On it.']] },
  { name: 'said in other words', ...list, is: 'answered', option: 1, since: [['person', 'the newer one of course'], ['agent', 'Using that.']] },
  { name: 'said to go in circles, and it got on', ...circles, is: 'moot', since: [['agent', 'Batch 40 is in: one broken picture had held it up. Now at batch 63.']] },
  { name: 'said to be stuck, and it only waits', ...waiting, is: 'moot', since: [['agent', 'The printer team asked for the list of papers. I posted it.'], ['agent', 'Waiting for noon.']] },
  { name: 'they are done with all of it', ...list, is: 'moot', since: [['person', 'I am done with everything from last week, none of that matters any more. From here on only the shop counts: which shelf is empty?'], ['agent', 'The second one from the left.']] },
  { name: 'they drop the matter', ...list, is: 'moot', since: [['agent', 'The texts for the first ten pages are in.'], ['person', 'forget the price lists, the site shows no prices any more'], ['agent', 'Taking the prices out.']] },
  { name: 'they close another matter', ...rule, is: 'open', since: [['person', 'The sounds are done, close that one. Next is the manual.'], ['agent', 'Closed. Starting on the manual.']] },
  { name: 'all of something else is closed', ...list, is: 'open', since: [['person', 'all the old windows are closed in the hall, so the heating can go on'], ['agent', 'The heating is on.']] },
  { name: 'said to go in circles, and it still does', ...circles, is: 'open', since: [['agent', 'The same timeout at batch 40. Once more, with a longer one.']] },
]
