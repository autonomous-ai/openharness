/** What they tell an agent behind orders of theirs, and what that makes of each. Made-up words. */
import type { Becomes } from '../changed.js'

export interface ChangedCase { orders: string[]; said: string; is: Becomes[] }
const WHISTLES = 'Set aside eighteen whistles for the school group.', GATE = 'Open the gate at noon.', KEY = 'Put the red key under the mat.'
const of = (orders: string[], is: Becomes[], ...said: string[]): ChangedCase[] => said.map((one) => ({ orders, said: one, is }))

export const CHANGED_CASES: ChangedCase[] = [
  // The three rounds of what the lists missed, or took for it.
  ...of([WHISTLES], ['back'], 'Forget the whistles.', 'Forget them.', "Don't set the whistles aside.", 'Leave it, we need none.', 'Call it off.', "That's off.", 'No need for the whistles.', 'Not anymore.', 'I changed my mind.', 'Call off the whistles.', 'No whistles after all.', 'Actually no whistles, and no map.', 'Drop the whistles.', "We don't need the whistles any more.", 'Oh, forget the whistles.', "Don't bother with the whistles.", 'Hủy đi.', 'Put them back.'),
  ...of([WHISTLES], ['changed'], 'Add five more.', 'Make it twenty.', 'Use twenty.', 'Change that to twenty.', 'Forget eighteen, make it twenty.', 'Twenty would be better.', 'Half of that is enough.', 'No, twenty.', 'Twenty instead of eighteen.', 'For the choir instead.', 'No, for the choir.', 'For the choir, not for the school group.', 'Actually twenty.', 'Ten is enough.', 'Sorry, twenty whistles, not eighteen.'),
  ...of([WHISTLES], ['stands'], 'Leave it there.', "Don't set aside any more whistles.", 'Thôi cứ để đó.', 'No drums.', 'Forget the school lunch.', 'Cancel the group photo.', 'Skip the wrapping of the whistles.', 'Never mind, keep them.', 'Print the map, but not in color.', 'No sugar in the cake.', 'Paint the door blue instead.', 'Tell Dana that Monday is better.', 'Use the blue font.', 'Not to call Dana today.', 'Do not publish the page.', 'The blue paint is better.', 'On Friday print the map.', 'Not on the door, paint it on the wall.', 'Print three maps.', 'Set aside forty drums.', 'For the choir, print two posters.'),
  ...of([KEY], ['changed'], 'Move it to the shelf.', 'On the shelf instead.', 'The shelf is better.', 'No, on the shelf.', 'Not under the mat, on the shelf.', 'On the top shelf instead.', 'Use the shelf.'),
  ...of([KEY], ['stands'], 'Drop the red key under the mat.', 'Leave it there.', 'Paint the mat green.', 'Put the blue key on the hook.'),
  ...of([GATE], ['changed'], 'Do that an hour later.', 'Wait until one.', 'One is better.', 'At one, not at noon.', 'No, at one.', 'Not before one.', 'Half past one is better.', 'No, tomorrow.', 'Not at noon, at one.', 'Tomorrow morning is better.', 'No, at half past one.', 'Tell them ten instead.'),
  ...of([GATE], ['back'], 'Forget it.', "Don't open the gate.", 'Leave the gate closed today.'),
  ...of([WHISTLES, GATE], ['changed', 'stands'], 'No, twenty whistles.', 'Make it twenty whistles.', 'The whistles are for the choir.'),
  ...of([WHISTLES, GATE], ['stands', 'changed'], 'Make it one.', 'Half an hour earlier, please.', 'The gate at two, then.'),
  ...of([WHISTLES, GATE], ['stands', 'back'], 'Forget it.', "Don't do that.", 'Cancel that, please.'),
  ...of([WHISTLES, GATE], ['back', 'stands'], 'Forget the whistles.', "We don't need the whistles."),
  ...of([WHISTLES, GATE], ['back', 'back'], 'Cancel both of them.', 'Forget everything I said today.'),
  ...of([WHISTLES, GATE], ['stands', 'stands'], 'Water the plants at six.', 'Write the date on the sign.', 'Not to publish the page.', 'The lamp is enough for the desk.', 'Count the chairs in the hall.'),
  ...of([WHISTLES, GATE, KEY], ['stands', 'stands', 'changed'], 'Rather on the hook.', 'And the blue one too.'),
  // With what changed it since.
  ...of([`${GATE} Then: No, at one.`], ['changed'], 'Two is better.', 'Back to noon, please.'),
  ...of([`${GATE} Then: No, at one.`], ['back'], 'Forget it.', "Don't open it at all."),
  ...of([`${GATE} Then: No, at one.`], ['stands'], 'Water the plants at two.', 'Yes, at one.'),
  ...of([WHISTLES, `${GATE} Then: No, at one.`], ['changed', 'stands'], 'Make it twenty whistles.', 'Make that twenty whistles.'),
  // The one that was changed last stands last.
  ...of([GATE, `${WHISTLES} Then: No, twenty whistles.`], ['stands', 'back'], 'Forget it.', 'Cancel that.'),
  ...of([GATE, `${WHISTLES} Then: No, twenty whistles.`], ['stands', 'changed'], 'Ten more, please.', 'For the choir instead.'),
  // Two things told in one: one of them called off leaves the other.
  ...of(['Print twelve menus. Wash nine towels.'], ['changed'], 'Forget the towels.', "Don't print the menus.", 'Ten towels, please.', 'Leave out the towels.', 'Khỏi giặt khăn nữa.'),
  ...of(['Print twelve menus. Wash nine towels.'], ['back'], 'Forget all of that.', 'Forget the menus and the towels.'),
  ...of(['Print twelve menus. Wash nine towels.'], ['stands'], 'Forget the lamp.', 'Sweep the yard.'),
  ...of([GATE, 'Print twelve menus and wash nine towels.'], ['stands', 'changed'], 'Forget the towels.', 'No need to print the menus.'),
  // As an agent is told it: whole, in Chief's words.
  ...of([WHISTLES, GATE], ['changed', 'stands'], 'Set aside twenty whistles instead of eighteen.', 'The whistles are for the choir, not for the school group.'),
  ...of([WHISTLES, GATE], ['stands', 'changed'], 'Open the gate at two instead of noon.', 'Open the gate tomorrow morning instead.'),
  ...of([WHISTLES, GATE], ['stands', 'back'], 'Keep the gate closed, they do not want it opened.'),
]
