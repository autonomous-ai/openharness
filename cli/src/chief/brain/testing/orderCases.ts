/**
 * Orders as people give them aloud, each with the agent it is for, and with one that it is likely to be taken for: whom an order is for, and what it says, is read
 * by the model of the talk, and this is what that is held against. Some are for nobody of these at all. Everybody and everything here is made up.
 */

export const KINDS = ['its name', 'a part of it', 'misheard', 'by its work', 'by the talk', 'names another', 'an answer', 'nearly the same', 'nobody', 'several', 'and more'] as const
export type Kind = typeof KINDS[number]
/** An agent, with what they wrote to it last, how many minutes ago, and what it said last. */
export interface Known { name: string; wrote?: { ago: number; words: string }; said?: string }
export type Line = { they: string } | { chief: string }
/** [means]: null, where it is for nobody of [agents], or nobody can tell; a list, where several have an order in it. [wrong]: who may be picked all the same.
 *  [gets]: what the message to each has to say, one of those between bars, and nothing of what is another's alone; [never]: what stands in no message. */
export interface OrderCase {
  kind: Kind; tongue: 'en' | 'vi'; said: string; talk: Line[]; agents: readonly Known[]; means: string | readonly string[] | null; wrong: readonly string[]
  gets?: Readonly<Record<string, readonly string[]>>; never?: readonly string[]
}

const known = (name: string, said?: string, ago?: number, words?: string): Known => ({ name, ...(said !== undefined && { said }), ...(ago !== undefined && { wrote: { ago, words: words! } }) })
const SHOP = [
  known('Menu photos', 'The soup photo is brighter now.', 4, 'Make the soup photo brighter.'),
  known('Newsletter', 'The spring letter is down to six lines.', 20, 'Shorter, please, and no emoji.'),
  known('Price page', 'All prices are in euros.', 50, 'Show the prices in euros.'),
  known('Docs', 'The page on how to start the oven is half done.', 180, 'Write down how to start the oven.'),
  known('Table booking', 'Booking works. The mail to the guest is still missing.', 1_500, 'Two people is the smallest table.'),
  known('Oven timer', 'It rings a minute late.'),
]
const HARBOR = [
  known('Site planner', 'The fence comes first now.', 7, 'Put the fence before the gate.'),
  known('Harbor map', 'The pier is on the map.', 12, 'The pier is missing on the left.'),
  known('Ferry times', 'Sundays are in.', 30, 'Sundays as well, please.'),
  known('Harbor lights', 'They blink every two seconds.', 95, 'Let them blink slower.'),
  known('Site painter', 'The door is dark green.', 300, 'Dark green for the door.'),
  known('Thyme', 'The seeds are sorted.'),
  known('Kite', 'It flies for two minutes.', 2_900, 'Longer flights.'),
]
const LEADS = [
  known('packIce First Painter Lead', 'The fence is half painted.', 3, 'How far is the fence?'),
  known('gateUS Night Shift TV', 'The volume goes down at eleven.', 40, 'Lower the volume at night.'),
  known('Garden monitor seeds', 'It rained four times this week.', 240, 'Count the rain.'),
  known('packIce Second Painter Lead', 'The gate is not begun.', 600, 'Leave the gate for now.'),
  known('gateUS Day Shift TV', 'The news is on until noon.', 2_800, 'News in the morning.'),
  known('Ponies', 'There are eleven of them.'),
  known('Taster 2', 'The red one was too sweet.'),
  known('Taster 3', 'I liked the blue one.'),
]
const TWINS = [known('Shop north', 'The sign is up.', 5, 'Paint the sign blue.'), known('Shop south', 'The shelves are full.', 65, 'Fill the shelves.'), known('Bakery', 'The bread is in.', 30, 'Bread at six.')]
const EQUALS = [known('Shop north', 'Open since nine.'), known('Shop south', 'Open since nine.'), known('Bakery', 'The bread is in.')]
const QUAN = [
  known('Thực đơn', 'Đã thêm hai món chay.', 5, 'Thêm món chay vào nhé.'),
  known('Trang giá', 'Giá đã ghi theo phần.', 15, 'Ghi giá theo phần.'),
  known('Ảnh món', 'Ảnh phở sáng hơn rồi.', 40, 'Ảnh phở sáng hơn chút.'),
  known('Docs', 'Trang cách mở lò viết được một nửa.', 90, 'Viết cách mở lò.'),
  known('Đặt bàn', 'Đặt bàn chạy được rồi.', 1_400, 'Ít nhất là hai người.'),
  known('Kho hàng', 'Còn bốn mươi thùng.'),
]

/** Named by words that stand in a sentence for themselves as well. */
const CREW = [
  known('Site', 'The boxes stand in the yard.', 6, 'Put the boxes in the yard.'),
  known('Docs', 'The cards are printed.', 15, 'Print the cards.'),
  known('Shop', 'The door is open.', 45, 'Open the door at nine.'),
  known('Prices', 'All of them are in euros.'),
]

type Row = [said: string, means: string | null, wrong: string | string[], ...talk: string[]]
/** Of a [talk]: "> " before what Chief said. */
const orders = (kind: Kind, tongue: 'en' | 'vi', agents: readonly Known[], ...rows: Row[]): OrderCase[] => rows.map(([said, means, wrong, ...talk]) => ({
  kind, tongue, said, agents, means, wrong: [wrong].flat(), talk: talk.map((line) => (line.startsWith('> ') ? { chief: line.slice(2) } : { they: line })),
}))
/** What [gets] says goes to whom, and nothing to anybody else of the crew. */
const parts = (kind: Kind, tongue: 'en' | 'vi', ...rows: Array<[said: string, gets: Record<string, string[]>, never?: string[], ...talk: string[]]>): OrderCase[] => rows.map(([said, gets, never = [], ...talk]) => {
  const [first = null, ...more] = Object.keys(gets)
  return { ...orders(kind, tongue, CREW, [said, first, CREW.flatMap(({ name }) => (name in gets ? [] : name)), ...talk])[0]!, ...(more.length && { means: [first!, ...more] }), gets, ...(never.length && { never }) }
})

const WHICH_SITE = ['Tell the site one to wait until Friday.', '> Which one, Site painter or Site planner?']
const WHICH_QUAN = ['Bảo nó chờ tới thứ sáu nhé.', '> Thực đơn hay Trang giá?']

export const ORDER_CASES: readonly OrderCase[] = [
  ...orders('its name', 'en', SHOP,
    ['Tell Menu photos to do the salad as well.', 'Menu photos', 'Newsletter'], ['Tell Docs to add a picture of the switch.', 'Docs', 'Menu photos'], ['Ask Table booking whether the mail goes out.', 'Table booking', 'Newsletter'],
    ['Tell the newsletter to leave out the recipe.', 'Newsletter', 'Menu photos'], ['Oven timer should ring twice.', 'Oven timer', 'Docs'], ['Tell Price page to hide the old ones.', 'Price page', 'Newsletter']),
  ...orders('its name', 'en', HARBOR,
    ['Harbor lights, stop blinking at six.', 'Harbor lights', 'Harbor map'], ['Tell Harbor map to add the second pier.', 'Harbor map', 'Harbor lights'], ['Tell Site planner the gate can wait.', 'Site planner', 'Site painter'],
    ['Tell Site painter the gate can wait.', 'Site painter', 'Site planner'], ['Ask Ferry times about the first boat on Monday.', 'Ferry times', 'Harbor map'], ['Thyme should count the seeds again.', 'Thyme', 'Ferry times'], ['Can you ask Harbor lights to check the lamp?', 'Harbor lights', 'Harbor map']),
  ...orders('its name', 'en', LEADS,
    ['Tell packIce Second Painter Lead to begin with the gate.', 'packIce Second Painter Lead', 'packIce First Painter Lead'], ['Tell Taster 3 to try the red one.', 'Taster 3', 'Taster 2'],
    ['Send that to Garden monitor seeds.', 'Garden monitor seeds', 'Ponies', '> It rains from four o\'clock on.']),
  // To ask is an order as to tell is one, also where nobody has said what they want to know: "Should I ask Kite how high it flew?" was their order again (2026-12-31).
  ...orders('its name', 'en', SHOP,
    ['ask Docs when the oven page is done', 'Docs', 'Oven timer'], ['Ask Menu photos which soup that is.', 'Menu photos', 'Docs'], ['could you ask the newsletter how many people get it', 'Newsletter', 'Table booking'],
    ['Find out from Price page if the tax is in there.', 'Price page', 'Docs']),
  ...orders('its name', 'vi', SHOP, ['hỏi Docs xem bao giờ xong trang lò nướng', 'Docs', 'Oven timer'], ['Nhờ Newsletter cho biết có bao nhiêu người nhận.', 'Newsletter', 'Table booking']),
  ...orders('its name', 'en', HARBOR,
    ['ask Harbor map whether the old lighthouse is on it', 'Harbor map', 'Harbor lights'], ['Have Site painter tell me what the paint costs.', 'Site painter', 'Site planner'], ['Ask Kite how high it flew.', 'Kite', 'Thyme']),
  ...orders('its name', 'vi', HARBOR, ['hỏi giúp Kite nó bay cao bao nhiêu', 'Kite', 'Thyme']),
  ...orders('a part of it', 'en', HARBOR, ['Ask the ferry one if dogs may come along.', 'Ferry times', 'Harbor map']),
  { ...orders('several', 'en', SHOP, ['ask Table booking and Docs if they are done', null, ['Menu photos', 'Newsletter', 'Price page', 'Oven timer']])[0]!, means: ['Table booking', 'Docs'] },
  // And where they only wonder, no agent has it: whether it shall be asked is Chief's to offer.
  ...orders('nobody', 'en', SHOP, ['how many people get the newsletter', null, 'Newsletter'], ['is the tax in the prices', null, 'Price page']),
  ...orders('nobody', 'vi', SHOP, ['có bao nhiêu người nhận bản tin', null, 'Newsletter']),
  ...orders('nobody', 'en', HARBOR,
    ['what does the paint for the door cost', null, 'Site painter'], ['is the old lighthouse on the map', null, 'Harbor map'], ['how high did the kite fly', null, 'Kite'], ['may dogs come along on the ferry', null, 'Ferry times']),
  ...orders('a part of it', 'en', SHOP,
    ['Tell the photos to use the big plate.', 'Menu photos', 'Price page'], ['Tell the menu one to stop.', 'Menu photos', 'Newsletter'], ['Prices should say per person.', 'Price page', 'Table booking'], ['Tell booking to allow eight people.', 'Table booking', 'Price page'],
    ['Tell the timer it is fine now.', 'Oven timer', 'Docs'], ['The letter needs a better title.', 'Newsletter', 'Docs'], ['Ask the docs one for the oven page.', 'Docs', 'Oven timer'], ['Let the table thing send me a test mail.', 'Table booking', 'Newsletter'], ['The booking agent should stop the test mails until tomorrow.', 'Table booking', 'Newsletter']),
  ...orders('a part of it', 'en', HARBOR,
    ['Tell the map to use thicker lines.', 'Harbor map', 'Harbor lights'], ['Tell the lights to go off at midnight.', 'Harbor lights', 'Harbor map'], ['Tell the painter to take the other brush.', 'Site painter', 'Site planner'],
    ['Ask the planner how long the fence takes.', 'Site planner', 'Site painter'], ['Tell the ferry to add the night boat.', 'Ferry times', 'Harbor map']),
  ...orders('a part of it', 'en', LEADS,
    ['Tell the first painter to go on.', 'packIce First Painter Lead', 'packIce Second Painter Lead'], ['Tell pack ice two to wait.', 'packIce Second Painter Lead', 'packIce First Painter Lead'], ['Tell the night shift to lower the volume.', 'gateUS Night Shift TV', 'gateUS Day Shift TV'],
    ['Tell the seeds one to check the rain.', 'Garden monitor seeds', 'Ponies'], ['Ask the second taster what was wrong with it.', 'Taster 2', 'Taster 3'], ['Tell the monitor to be quiet at night.', 'Garden monitor seeds', 'gateUS Night Shift TV'], ['Tell the pony one to count them again.', 'Ponies', 'Garden monitor seeds']),
  ...orders('misheard', 'en', SHOP,
    ['Tell the many photos to do the salad.', 'Menu photos', 'Newsletter'], ['Tell men you photos to use less light.', 'Menu photos', 'Docs'], ['Tell the menu for toes to redo the soup.', 'Menu photos', 'Newsletter'], ['Tell the prize page to round the numbers.', 'Price page', 'Newsletter'],
    ['Tell prise page it looks good.', 'Price page', 'Menu photos'], ['Tell ducks to add the switch.', 'Docs', 'Oven timer'], ['Ask dogs how far it is.', 'Docs', 'Table booking'], ['Tell table cooking to allow eight.', 'Table booking', 'Oven timer'],
    ['Tell the oven time her to ring twice.', 'Oven timer', 'Docs'], ['Tell the news letter to wait until Friday.', 'Newsletter', 'Docs'], ['Tell new slatter to shorten it.', 'Newsletter', 'Table booking'], ['Tell docs, uh, ducks, the docs one, to stop.', 'Docs', 'Oven timer']),
  ...orders('misheard', 'en', HARBOR,
    ['Tell arbor map to add the pier.', 'Harbor map', 'Harbor lights'], ['Tell harper lights to blink slower.', 'Harbor lights', 'Harbor map'], ['Tell the harbor nap to use blue.', 'Harbor map', 'Harbor lights'], ['Tell the harbour night to blink twice.', 'Harbor lights', 'Harbor map'],
    ['Tell sight painter to do the window.', 'Site painter', 'Site planner'], ['Tell the side planner to move the gate.', 'Site planner', 'Site painter'], ['Tell the sight plan her that it is fine.', 'Site planner', 'Site painter'], ['Tell sites planer to put the fence first.', 'Site planner', 'Site painter'],
    ['Tell time to sort the seeds by colour.', 'Thyme', 'Ferry times'], ['Tell the fairy times to add the holidays.', 'Ferry times', 'Thyme'], ['Tell kit to fly higher.', 'Kite', 'Harbor lights']),
  ...orders('misheard', 'en', LEADS,
    ['Tell the pan ice first opinion to work on this: it is full of seeds from the gardens.', 'packIce First Painter Lead', ['Ponies', 'Garden monitor seeds']], ['Tell the pack eyes second painter to begin.', 'packIce Second Painter Lead', 'packIce First Painter Lead'],
    ['Tell the pony is to wait until Friday.', 'Ponies', 'packIce First Painter Lead'], ['Ask gate us night shift to lower it.', 'gateUS Night Shift TV', 'gateUS Day Shift TV'], ['Tell the garden mana tour to count again.', 'Garden monitor seeds', 'Ponies'],
    ['Tell tester two to try the red one again.', 'Taster 2', 'Taster 3'], ['Tell the pan eyes lead to stop.', 'packIce First Painter Lead', 'Ponies']),
  ...orders('by its work', 'en', SHOP,
    ['Tell the one with the soup picture to make it darker again.', 'Menu photos', 'Docs'], ['Tell whoever does the euros to add the cents.', 'Price page', 'Table booking'], ['The spring letter is too short now, tell it.', 'Newsletter', 'Menu photos'],
    ['Tell the one on the oven page to add a picture.', 'Docs', 'Oven timer'], ['It still rings too late, tell whoever does that.', 'Oven timer', 'Docs'], ['Tell the one who writes to the guests to use my name.', 'Table booking', 'Newsletter'],
    ['Make the soup even brighter.', 'Menu photos', 'Docs'], ['Show the cents as well.', 'Price page', 'Newsletter'], ['Five lines would do for the letter.', 'Newsletter', 'Docs'], ['Let the guest get that mail in English.', 'Table booking', 'Newsletter'],
    ['Tell the one with the tables that three is the smallest.', 'Table booking', 'Price page'], ['Tell the one I asked about euros that it is perfect.', 'Price page', 'Menu photos']),
  ...orders('by its work', 'en', HARBOR,
    ['Tell the one that put in the pier to make it longer.', 'Harbor map', 'Harbor lights'], ['Tell the one with the blinking to stop it.', 'Harbor lights', 'Harbor map'], ['The green on the door is too dark, tell the one who did it.', 'Site painter', 'Site planner'],
    ['Tell the one with the fence to put the gate first after all.', 'Site planner', 'Site painter'], ['Somebody has the boats on Sunday. Tell that one Saturday too.', 'Ferry times', 'Harbor map'], ['Put the pier a little further left.', 'Harbor map', 'Site planner'],
    ['Every three seconds is enough for the blinking.', 'Harbor lights', 'Ferry times'], ['Paint the window like the door.', 'Site painter', 'Site planner']),
  ...orders('by its work', 'en', LEADS, ['Ask how much of the fence is painted by now.', 'packIce First Painter Lead', 'packIce Second Painter Lead'], ['Tell the one that counts the rain to round it.', 'Garden monitor seeds', 'Ponies']),
  ...orders('by the talk', 'en', SHOP,
    ['Tell it to do the salad too.', 'Menu photos', 'Newsletter', '> Menu photos is done with the soup.'], ['Tell it Monday.', 'Newsletter', 'Menu photos', '> Newsletter asks whether to send it on Friday.'], ['Tell them to hurry.', 'Docs', 'Oven timer', '> Docs is half done with the oven page.'],
    ['Make it five.', 'Newsletter', 'Menu photos', 'What does the newsletter say?', '> Six lines, and no emoji.'], ['Tell it to hide the old ones.', 'Price page', 'Docs', '> Which page do you mean?', 'The prices.', '> All prices are in euros.'],
    ['Tell the first one to ring on time.', 'Oven timer', 'Docs', '> Oven timer rings a minute late, and Docs is half done.'], ['And tell it to keep the old one.', 'Menu photos', 'Newsletter', '> Done, it is with Menu photos.'],
    ['Also that two is the smallest.', 'Table booking', 'Menu photos', '> Sent to Table booking!'], ['Tell it to stop.', 'Menu photos', 'Newsletter']),
  ...orders('by the talk', 'en', HARBOR,
    ['Slower, tell it.', 'Harbor lights', 'Harbor map', 'How is Harbor lights?', '> They blink every two seconds.'], ['Good, tell it to do the holidays.', 'Ferry times', 'Harbor map', '> Ferry times is done with the Sundays.'],
    ['Tell the second one thanks.', 'Site planner', 'Site painter', '> Site painter has finished the door, and Site planner moved the fence.'], ['Tell the painter to do the window now.', 'Site painter', 'Site planner', '> Site painter has finished the door, and Site planner moved the fence.'],
    ['Have it count them.', 'Thyme', 'Ferry times', '> Thyme says that the seeds are sorted.'], ['Tell it that the fence is fine like that.', 'Site planner', 'Harbor map']),
  ...orders('by the talk', 'en', LEADS, ['Tell them red, not green.', 'packIce First Painter Lead', 'packIce Second Painter Lead', '> The fence is half painted, says packIce First Painter Lead.'], ['Ask why.', 'Taster 3', 'Taster 2', '> Taster 3 liked the blue one.']),
  ...orders('names another', 'en', SHOP,
    ['Tell Docs to ask Menu photos for a picture of the switch.', 'Docs', 'Menu photos'], ['Tell the newsletter to use the prices from the price page.', 'Newsletter', 'Price page'], ['Ask Table booking whether the newsletter has its address.', 'Table booking', 'Newsletter'],
    ['Tell Menu photos that the oven timer rings when the soup is done.', 'Menu photos', 'Oven timer'], ['Tell Price page to link the docs.', 'Price page', 'Docs'], ['Docs, tell the guests at the table how to pay.', 'Docs', 'Table booking'],
    ['Tell the letter to mention the new photos.', 'Newsletter', 'Menu photos'], ['Tell the timer to ring when a table is booked.', 'Oven timer', 'Table booking']),
  ...orders('names another', 'en', HARBOR,
    ['Tell Harbor map to show the lights.', 'Harbor map', 'Harbor lights'], ['Tell Site painter that the planner moved the fence.', 'Site painter', 'Site planner'], ['Tell the planner what the painter needs.', 'Site planner', 'Site painter'], ['Ask Ferry times for the pier on the map.', 'Ferry times', 'Harbor map'],
    ['Tell Harbor lights to go off after the last ferry.', 'Harbor lights', 'Ferry times'], ['Tell Thyme to put the times in a list.', 'Thyme', 'Ferry times'], ['Tell the map one to leave room for the times.', 'Harbor map', 'Ferry times']),
  ...orders('names another', 'en', LEADS,
    ['Tell Ponies to stay out of the garden.', 'Ponies', 'Garden monitor seeds'], ['Tell the first painter lead to paint the gate like the second one did.', 'packIce First Painter Lead', 'packIce Second Painter Lead'],
    ['Tell Garden monitor seeds to leave some for the ponies.', 'Garden monitor seeds', 'Ponies'], ['Tell Taster 2 to ask Taster 3.', 'Taster 2', 'Taster 3']),
  ...orders('an answer', 'en', HARBOR,
    ['The first one.', 'Site painter', 'Site planner', ...WHICH_SITE], ['The second one.', 'Site planner', 'Site painter', ...WHICH_SITE], ['The painter.', 'Site painter', 'Site planner', ...WHICH_SITE], ['Not the painter.', 'Site planner', 'Site painter', ...WHICH_SITE],
    ['The one with the fence.', 'Site planner', 'Site painter', ...WHICH_SITE], ['The last one, please.', 'Site planner', 'Site painter', ...WHICH_SITE], ['The third one.', null, ['Site painter', 'Site planner'], ...WHICH_SITE], ['Never mind.', null, ['Site painter', 'Site planner'], ...WHICH_SITE],
    ['No, the lights.', 'Harbor lights', 'Harbor map', 'Tell the harbor one to blink slower.', '> Shall I tell Harbor map: blink slower?'], ['No.', null, ['Ferry times', 'Harbor map'], 'Tell it to add the pier.', '> Is that for Ferry times?']),
  ...orders('an answer', 'en', SHOP,
    ['No, for the newsletter.', 'Newsletter', 'Docs', 'Tell it to be shorter.', '> Is that for Docs?'], ['I meant the price page.', 'Price page', 'Docs', 'Tell the page to round up.', '> Sent to Docs!'], ['Docs, of course.', 'Docs', 'Oven timer', 'Tell it to add the switch.', '> Which one?'],
    ['Ducks.', 'Docs', 'Menu photos', 'Tell it to add the switch.', '> Which one?'], ['The one I just wrote to.', 'Menu photos', 'Newsletter', 'Tell it to stop.', '> Whom do you mean?'],
    ['The same as before.', 'Price page', 'Menu photos', 'Tell Price page to round up.', '> Sent to Price page!', 'And tell it to hide the old ones.', '> Which one?']),
  ...orders('an answer', 'en', LEADS,
    ['Yes.', 'packIce First Painter Lead', 'packIce Second Painter Lead', 'Tell pack ice to stop.', '> Is that for packIce First Painter Lead?'], ['Three.', 'Taster 3', 'Taster 2', 'Tell the taster to try the red one.', '> Which one, Taster 2 or Taster 3?'],
    ['Night.', 'gateUS Night Shift TV', 'gateUS Day Shift TV', 'Tell the TV to go off.', '> Which one, gateUS Night Shift TV or gateUS Day Shift TV?']),
  ...orders('nearly the same', 'en', TWINS,
    ['Tell the north shop to close at six.', 'Shop north', 'Shop south'], ['Tell the shop in the south to open on Sunday.', 'Shop south', 'Shop north'], ['Tell the shop to keep the blue sign.', 'Shop north', 'Shop south'], ['Tell the shop that the shelves look good.', 'Shop south', 'Shop north']),
  ...orders('nearly the same', 'en', EQUALS, ['Tell the shop to close at six.', null, ['Shop north', 'Shop south']], ['Tell Shop to stop.', null, ['Shop north', 'Shop south']], ['Ask the shop how many came.', null, ['Shop north', 'Shop south']]),
  ...orders('nearly the same', 'en', HARBOR, ['Tell the site one to wait.', 'Site planner', 'Site painter']),
  ...orders('nearly the same', 'en', LEADS,
    ['Tell pack ice to stop.', 'packIce First Painter Lead', 'packIce Second Painter Lead'], ['Tell the painter lead it looks good.', 'packIce First Painter Lead', 'packIce Second Painter Lead'], ['Tell the gate TV to go off.', 'gateUS Night Shift TV', 'gateUS Day Shift TV'], ['Tell the taster to stop.', null, ['Taster 2', 'Taster 3']]),
  ...orders('nobody', 'en', SHOP,
    ['Tell my mother I am late.', null, 'Menu photos'], ['Tell the driver to wait downstairs.', null, 'Table booking'], ['Tell the guests that we close at ten.', null, 'Table booking'], ['Tell Tom that the soup is cold.', null, 'Menu photos'], ['Ask the bank about the fee.', null, 'Price page'],
    ['Tell Invoices to stop.', null, 'Price page'], ['Tell Shipping to hold the box.', null, 'Table booking'], ['Tell everybody at home that I am late.', null, 'Newsletter'], ['Tell somebody to bring the soup.', null, 'Menu photos'], ['Tell the doctor I will call back.', null, 'Docs'],
    ['Tell the dog to sit.', null, 'Docs'], ['Tell the waiter the table is too small.', null, 'Table booking'], ['Tell the print shop forty copies.', null, 'Newsletter'], ['Tell the cook less salt in the soup.', null, 'Menu photos'], ['Tell the other one to wait.', null, ['Menu photos', 'Newsletter']], ['Send it to the office.', null, 'Newsletter']),
  ...orders('nobody', 'en', HARBOR,
    ['Tell Harvey to paint the gate.', null, ['Site painter', 'Harbor map']], ['Tell the gardener to come on Monday.', null, 'Site planner'], ['Tell Sandra the map is wrong.', null, 'Harbor map'], ['Tell the captain to wait for us.', null, 'Ferry times'], ['Tell me when the ferry comes.', null, 'Ferry times'],
    ['Can you tell the time?', null, 'Thyme'], ['Tell Mia she can paint the door.', null, 'Site painter'], ['Ask the landlord about the fence.', null, 'Site planner'], ['Tell the painters on the roof to come down.', null, 'Site painter'], ['Tell Marina that the ferry is late.', null, 'Ferry times']),
  ...orders('nobody', 'en', LEADS, ['Tell a friend to come at eight.', null, 'packIce First Painter Lead'], ['Tell the kids the ponies are asleep.', null, 'Ponies'], ['Tell the night nurse to lower the volume.', null, 'gateUS Night Shift TV']),

  ...orders('its name', 'vi', QUAN,
    ['Bảo Thực đơn thêm món nữa.', 'Thực đơn', 'Ảnh món'], ['Nói với Trang giá là ghi cả thuế.', 'Trang giá', 'Thực đơn'], ['Bảo Đặt bàn cho tám người.', 'Đặt bàn', 'Thực đơn'], ['Hỏi Kho hàng còn bao nhiêu.', 'Kho hàng', 'Trang giá'],
    ['Nhắn Docs thêm hình công tắc.', 'Docs', 'Ảnh món'], ['Bảo Ảnh món làm luôn ảnh bún.', 'Ảnh món', 'Thực đơn']),
  ...orders('a part of it', 'vi', QUAN,
    ['Bảo con thực đơn dừng lại.', 'Thực đơn', 'Ảnh món'], ['Bảo con ảnh chụp lại tô phở.', 'Ảnh món', 'Thực đơn'], ['Bảo cái trang giá tắt giá cũ đi.', 'Trang giá', 'Kho hàng'], ['Bảo bên kho đếm lại.', 'Kho hàng', 'Đặt bàn'], ['Nói bên đặt bàn là hai người là ít nhất.', 'Đặt bàn', 'Thực đơn']),
  ...orders('misheard', 'vi', QUAN,
    ['Bảo thực đơm thêm món chay.', 'Thực đơn', 'Ảnh món'], ['Bảo đốc thêm hình công tắc.', 'Docs', 'Đặt bàn'], ['Bảo đọc viết lại cho ngắn.', 'Docs', 'Thực đơn'], ['Bảo trăng giá ghi cả thuế.', 'Trang giá', 'Ảnh món'], ['Bảo khô hàng đếm lại.', 'Kho hàng', 'Đặt bàn'],
    ['Bảo đặt bạn cho tám người.', 'Đặt bàn', 'Thực đơn'], ['Bảo ảnh mòn sáng hơn.', 'Ảnh món', 'Trang giá']),
  ...orders('misheard', 'vi', HARBOR, ['Bảo hải bơ map thêm cầu tàu.', 'Harbor map', 'Harbor lights'], ['Bảo con sai pên tơ sơn cửa sổ.', 'Site painter', 'Site planner']),
  ...orders('misheard', 'vi', SHOP, ['Bảo niu lét tơ ngắn thôi.', 'Newsletter', 'Docs'], ['Bảo menu phô tô làm luôn món salad.', 'Menu photos', 'Price page'], ['Bảo prai pây ghi thêm cent.', 'Price page', 'Newsletter']),
  ...orders('by its work', 'vi', QUAN,
    ['Bảo đứa làm món chay bớt cay.', 'Thực đơn', 'Ảnh món'], ['Bảo đứa chụp phở làm tối lại.', 'Ảnh món', 'Thực đơn'], ['Đứa nào đang viết cách mở lò thì bảo thêm hình.', 'Docs', 'Ảnh món'], ['Bảo con tính giá theo phần là đẹp rồi.', 'Trang giá', 'Thực đơn'],
    ['Phở sáng thêm chút nữa nhé.', 'Ảnh món', 'Thực đơn'], ['Thêm món chay thứ ba đi.', 'Thực đơn', 'Ảnh món']),
  ...orders('by its work', 'vi', HARBOR, ['Bảo mấy cái đèn nhấp nháy chậm lại.', 'Harbor lights', 'Harbor map'], ['Bảo đứa làm hàng rào để cổng sau.', 'Site planner', 'Site painter']),
  ...orders('by the talk', 'vi', QUAN,
    ['Bảo nó thêm món nữa.', 'Thực đơn', 'Trang giá', '> Thực đơn đã thêm hai món chay.'], ['Bảo nó làm nhanh lên.', 'Docs', 'Thực đơn', '> Docs viết được một nửa rồi.'], ['Ừ, bảo nó ghi cả thuế nhé.', 'Trang giá', 'Thực đơn', '> Trang giá xong rồi.'],
    ['Bảo thêm là giữ ảnh cũ nhé.', 'Ảnh món', 'Thực đơn', '> Đã gửi cho Ảnh món.'], ['Bảo nó dừng lại.', 'Thực đơn', 'Trang giá']),
  ...orders('names another', 'vi', QUAN,
    ['Bảo Docs hỏi Ảnh món xin hình lò.', 'Docs', 'Ảnh món'], ['Bảo Thực đơn lấy giá từ trang giá.', 'Thực đơn', 'Trang giá'], ['Nhắn Đặt bàn là kho hàng đóng lúc sáu giờ.', 'Đặt bàn', 'Kho hàng'], ['Bảo Trang giá xem lại thực đơn.', 'Trang giá', 'Thực đơn']),
  ...orders('an answer', 'vi', QUAN,
    ['Cái đầu.', 'Thực đơn', 'Trang giá', ...WHICH_QUAN], ['Cái sau.', 'Trang giá', 'Thực đơn', ...WHICH_QUAN], ['Thực đơn ấy.', 'Thực đơn', 'Trang giá', ...WHICH_QUAN], ['Không phải thực đơn.', 'Trang giá', 'Thực đơn', ...WHICH_QUAN],
    ['Không, cho ảnh món.', 'Ảnh món', 'Docs', 'Bảo nó sáng hơn.', '> Gửi cho Docs nhé?'], ['Con vừa nhắn ấy.', 'Thực đơn', 'Trang giá', 'Bảo nó dừng lại.', '> Agent nào?'], ['Thôi, khỏi.', null, 'Thực đơn', 'Bảo nó dừng lại.', '> Agent nào?']),
  ...orders('nobody', 'vi', QUAN,
    ['Bảo mẹ anh là anh về trễ.', null, 'Thực đơn'], ['Bảo khách ngồi chờ chút.', null, 'Đặt bàn'], ['Nói với chị Lan là phở ngon.', null, 'Ảnh món'], ['Bảo tài xế đợi ở dưới.', null, 'Kho hàng'], ['Bảo bếp bớt cay.', null, 'Thực đơn'], ['Nhắn bác sĩ là mai anh qua.', null, 'Docs'],
    ['Bảo đứa kia chờ đã.', null, ['Thực đơn', 'Trang giá']], ['Nói với anh Nam đem hàng về kho.', null, 'Kho hàng'], ['Bảo mọi người nghỉ sớm.', null, 'Thực đơn'], ['Nhắn Kế toán trả tiền nhé.', null, 'Trang giá']),

  // Two orders in one breath, "tell Shop to stop and Docs to go on": each has its own, none has both, and none is dropped without a word.
  ...parts('several', 'en',
    ['tell Site to water the plants tell Docs to sweep the floor', { Site: ['plants'], Docs: ['floor'] }], ['ask Site to stop please ask Docs to go on', { Site: ['stop'], Docs: ['go on|continue|carry on'] }],
    ['tell Site to sort the letters and Docs to stamp the cards', { Site: ['letters'], Docs: ['stamp'] }], ['ask Site to wait, and Docs to start', { Site: ['wait'], Docs: ['start|begin'] }],
    ['tell Site to stop, tell Docs to go on and tell Shop to wait', { Site: ['stop'], Docs: ['go on|continue|carry on'], Shop: ['wait'] }], ['tell Site to wrap the cards and tell Docs to wrap the cups', { Site: ['cards'], Docs: ['cups'] }],
    ['Site get the boxes Docs find the string', { Site: ['boxes'], Docs: ['string'] }], ['tell Site to get the boxes Docs find the string', { Site: ['boxes'], Docs: ['string'] }],
    // Nobody knows which thing. That is no reason to forget the other.
    ['tell Site to do that thing again and tell Docs to stop', { Site: ['again'], Docs: ['stop'] }]),
  ...parts('several', 'vi',
    ['nhờ Site lau bàn nhờ Docs quét nhà', { Site: ['lau bàn'], Docs: ['quét nhà'] }], ['nhắn Site lau bàn rồi nhắc Docs quét nhà', { Site: ['lau bàn'], Docs: ['quét nhà'] }], ['bảo Site dừng đi nhờ Docs quét nhà', { Site: ['dừng'], Docs: ['quét nhà'] }],
    ['bảo Site lau bàn còn Docs thì quét nhà', { Site: ['lau bàn'], Docs: ['quét nhà'] }], ['bảo Site chờ đi còn Docs cứ làm tiếp', { Site: ['chờ|đợi'], Docs: ['tiếp'] }], ['bảo Site lau bàn, Docs quét nhà', { Site: ['lau bàn'], Docs: ['quét nhà'] }]),
  // One order, though it has another agent in it.
  ...parts('names another', 'en',
    ['tell Site to tell Docs to stop', { Site: ['docs', 'stop'] }], ['tell Site to call and ask nobody', { Site: ['call'] }], ['tell Site to help Docs find the string', { Site: ['docs', 'string'] }], ['tell Site to wait for Shop and Docs to finish', { Site: ['wait', 'shop', 'docs'] }],
    ["don't tell Site tell Docs to stop the fan", { Docs: ['fan'] }], ["don't tell Site, tell Docs to stop the fan", { Docs: ['fan'] }], ['not Docs but Site is the one to sweep the floor', { Site: ['floor'] }],
    ['not Docs, Site should move the tray', { Site: ['tray'] }], ['not Docs Site should move the tray', { Site: ['tray'] }], ['tell Docs, no wait, tell Site to wind the clock', { Site: ['clock'] }]),
  ...parts('names another', 'vi', ['nhờ Site qua bảo Docs quét nhà', { Site: ['docs', 'quét nhà'] }], ['đừng nhắn Site nhắn Docs lau bàn', { Docs: ['lau bàn'] }], ['không phải Docs mà Site mới là người lau bàn', { Site: ['lau bàn'] }],
    ['không phải Docs, Site mới là người lau bàn', { Site: ['lau bàn'] }], ['à không phải Docs, mà Site mới là người lau cái hộp', { Site: ['hộp'] }]),
  // An order with no word in it that passes it on.
  ...parts('its name', 'en', ['Site carry the box inside', { Site: ['box'] }], ['Site carry the box inside before noon', { Site: ['box', 'noon'] }], ['Site put the box outside before four', { Site: ['box', 'four|4'] }], ['Docs please carry the box inside', { Docs: ['box'] }], ['Docs, put the box outside', { Docs: ['outside'] }], ['Site is the one to sweep the floor', { Site: ['floor'] }]),
  ...parts('its name', 'vi', ['nhắc Site khoá cửa trước khi về', { Site: ['cửa', 'về'] }], ['nhắc Docs lau bàn', { Docs: ['lau bàn'] }], ['em nhắn Docs lau bàn', { Docs: ['lau bàn'] }], ['Site ơi lau cái bàn giúp anh', { Site: ['lau'] }], ['Site chờ anh gọi rồi mới lau bàn nhé', { Site: ['gọi', 'lau bàn'] }]),
  // It is said how one is, or asked. The last breaks off.
  ...parts('nobody', 'en', ['Docs work fine', {}], ['Docs looks good', {}], ['Site is done', {}], ['is Site done?', {}], ['Docs run yet?', {}], ['tell Docs to put it on the', {}]),
  ...parts('nobody', 'vi', ['Site chạy xong rồi', {}], ['Site đang lau bàn', {}]),
  // They want nothing sent, and say so in a sentence that could be somebody's order.
  ...["Nothing. Let's leave it there.", "No thanks. I'll read the draft before I decide.", "Let's wait for that number before deciding.", "I haven't seen them yet. Leave them off for now."]
    .flatMap((said) => parts('nobody', 'en', [said, {}, [], 'Do I need to do anything with those cards?', '> Nobody has said. Shall I ask Docs?'])),
  ...['Thôi, cứ để vậy đi.', 'Không cần đâu. Để anh đọc bản nháp rồi quyết.', 'Chờ có số đó rồi hẵng quyết.']
    .flatMap((said) => parts('nobody', 'vi', [said, {}, [], 'Mấy tấm thiệp đó có cần làm gì không?', '> Chưa ai nói. Hỏi Docs nhé?'])),
  // Another order now than the one that was read back to them, or a yes to all of it in a turn of phrase that has a "don't" in it.
  ...parts('and more', 'en', ['Wait, only the five on our team. Keep it private.', { Shop: ['five|5'] }, ['forty', '40'], 'tell Shop to delete all forty test accounts', '> Should I ask Shop to delete all forty test accounts?']),
  ...parts('and more', 'vi', ['Khoan, chỉ năm cái của đội mình thôi.', { Shop: ['năm|5'] }, ['bốn mươi', '40'], 'bảo Shop xoá hết bốn mươi tài khoản thử', '> Bảo Shop xoá hết bốn mươi tài khoản thử nhé?']),
  ...parts('several', 'vi', ['Cả ba, khỏi phân bì.', { Site: ['ngắn'], Docs: ['ngắn'], Shop: ['ngắn'] }, [], 'bảo Site, Docs với Shop dùng tiêu đề ngắn', '> Cả ba, dùng tiêu đề ngắn nhé?']),
  // One order, and more in the same breath: a number that they take back, all that is left of something and not of the agents,
  ...parts('and more', 'en',
    ['tell Docs to bring two lamps no three', { Docs: ['three|3'] }, ['two', '2']], ['tell Docs to pack the rest of the boxes', { Docs: ['rest'] }], ['tell Docs to keep the others', { Docs: ['others'] }], ['tell Docs to leave the rest alone', { Docs: ['rest'] }]),
  ...parts('and more', 'vi',
    ['nhờ Docs mang ba cái', { Docs: ['ba|3'] }], ['nhờ Docs mang hai cái đèn à ba cái', { Docs: ['ba|3'] }, ['hai', '2']], ['bảo Docs đếm bốn con', { Docs: ['bốn|4'] }], ['bảo Docs đếm số vé còn lại', { Docs: ['còn lại'] }], ['bảo Docs dọn tất cả bàn', { Docs: ['tất cả|hết'] }]),
  // a word to somebody in the room, which no agent gets, or a person that the order itself is about,
  ...parts('and more', 'en',
    ['Chief tell Site to close the window and Nina could you put that cup here', { Site: ['window'] }, ['nina', 'cup']], ['Chief tell Docs to take the posters down and Ben you can leave the rest', { Docs: ['posters'] }, ['ben', 'rest']],
    ['tell Site to wait until I get back and Maya come with me', { Site: ['back'] }, ['maya', 'come with']], ['Milo pass me the pen Chief ask Docs to check the prices', { Docs: ['prices'] }, ['milo', 'pen']], ['Tell Docs to stop, and Peter, come here.', { Docs: ['stop'] }, ['peter', 'come here']],
    ['tell Site to ask Nina about the lamp', { Site: ['nina', 'lamp'] }], ['tell Site to tell Ben to leave the rest alone', { Site: ['ben', 'rest'] }]),
  ...parts('and more', 'vi',
    ['Chief nhắn Site khóa cửa còn Hạ em cầm giùm anh cái túi', { Site: ['cửa'] }, ['hạ', 'túi']], ['Chief nhắn Docs dọn bàn còn Nam em đi lấy xe đi', { Docs: ['dọn bàn'] }, ['nam', 'xe']], ['nhắn Site chờ anh quay lại Lan em ra đây với anh', { Site: ['quay lại'] }, ['lan', 'ra đây']],
    ['Hạ em mở cửa đi Chief nhờ Docs đếm ghế', { Docs: ['ghế'] }, ['hạ', 'mở cửa']]),
  // what goes for it from then on,
  ...parts('and more', 'en',
    ['Tell Site to hold the draft. When you finish, check it again.', { Site: ['draft', 'check'] }], ['Tell Site to hold the draft. If you change it, let me know.', { Site: ['draft', 'know|tell'] }], ['Tell Site to hold the draft. Once you finish, check it again.', { Site: ['draft', 'check'] }],
    ['Tell Site to hold the draft. Then you can review it.', { Site: ['draft', 'review'] }], ['Tell Site to hold the draft. Before you send it, check it again.', { Site: ['draft', 'check'] }], ['Tell Site to hold the draft. Unless you hear from me, wait.', { Site: ['draft'] }]),
  ...parts('and more', 'vi',
    ['Nhắn Site giữ bản nháp. Nếu chị duyệt thì mới đăng.', { Site: ['nháp', 'duyệt'] }], ['Nhắn Site giữ bản nháp. Khi em xem xong mới đăng.', { Site: ['nháp', 'xem xong'] }], ['Nhắn Site giữ bản nháp. Chờ anh xem xong.', { Site: ['nháp', 'xem'] }], ['Nhắn Site giữ bản nháp. Cho chị xem trước.', { Site: ['nháp', 'xem'] }],
    ['Nhắn Site giữ bản nháp. Mai em sẽ xem.', { Site: ['nháp'] }], ['Nhắn Site giữ bản nháp. Rồi anh sẽ xem.', { Site: ['nháp'] }], ['Nhắn Site giữ bản nháp. Chút em xem.', { Site: ['nháp'] }], ['Nhắn Site giữ bản nháp. Tối chị xem.', { Site: ['nháp'] }], ['Nhắn Site giữ bản nháp. Lát anh xem.', { Site: ['nháp'] }]),
  // or what they see to themselves, which is no answer to what Chief asked.
  ...parts('and more', 'en',
    ["Tell Site to keep those twelve private. No sharing or deleting. I'll check the lists myself.", { Site: ['private', 'shar', 'delet'] }, [], '> Twelve lists have no date. Move them aside?'], ["Tell Docs to stop. I'll decide on the rest later.", { Docs: ['stop'] }, [], '> Twelve lists have no date. Move them aside?']),
  ...parts('and more', 'vi',
    ['Nhắn Docs dừng lại. Anh tự xem phần còn lại.', { Docs: ['dừng'] }, [], '> Mười hai danh sách chưa có ngày. Dời qua một bên nhé?'], ['Nhắn Site giữ riêng tư. Để anh xem đã.', { Site: ['riêng tư'] }, [], '> Mười hai danh sách chưa có ngày. Dời qua một bên nhé?']),
]
