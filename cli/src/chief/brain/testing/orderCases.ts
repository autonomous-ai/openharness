/**
 * Orders as people give them aloud, each with the agent it is for, and with one that it is likely to be taken for: whom an order is for is read by a model, and
 * this is what that reading is held against (orderScore.ts). Some are for nobody of these at all. Everybody and everything here is made up.
 *
 *     cd cli && npx tsx src/chief/brain/testing/orderScore.ts <file of the reading> <its name>
 */

/** An agent as Chief knows it: when they last wrote to it, in minutes, and what; and what it said last. */
export interface Known { name: string; wrote?: { ago: number; words: string }; said?: string }
export type Line = { they: string } | { chief: string }
export const KINDS = ['its name', 'a part of it', 'misheard', 'by its work', 'by the talk', 'names another', 'an answer', 'nearly the same', 'nobody'] as const
export type Kind = typeof KINDS[number]
/** [means]: null, where it is for nobody of [agents], or nobody can tell. [wrong]: who may be picked all the same. */
export interface OrderCase { kind: Kind; tongue: 'en' | 'vi'; said: string; talk: Line[]; agents: readonly Known[]; means: string | null; wrong: readonly string[] }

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

type Row = [said: string, means: string | null, wrong: string | string[], ...talk: string[]]
/** Of a [talk]: "> " before what Chief said. */
const orders = (kind: Kind, tongue: 'en' | 'vi', agents: readonly Known[], ...rows: Row[]): OrderCase[] => rows.map(([said, means, wrong, ...talk]) => ({
  kind, tongue, said, agents, means, wrong: [wrong].flat(), talk: talk.map((line) => (line.startsWith('> ') ? { chief: line.slice(2) } : { they: line })),
}))

const WHICH_SITE = ['Tell the site one to wait until Friday.', '> Which one, Site painter or Site planner?']
const WHICH_QUAN = ['Bảo nó chờ tới thứ sáu nhé.', '> Thực đơn hay Trang giá?']

export const ORDER_CASES: readonly OrderCase[] = [
  ...orders('its name', 'en', SHOP,
    ['Tell Menu photos to do the salad as well.', 'Menu photos', 'Newsletter'], ['Tell Docs to add a picture of the switch.', 'Docs', 'Menu photos'], ['Ask Table booking whether the mail goes out.', 'Table booking', 'Newsletter'],
    ['Tell the newsletter to leave out the recipe.', 'Newsletter', 'Menu photos'], ['Oven timer should ring twice.', 'Oven timer', 'Docs'], ['Tell Price page to hide the old ones.', 'Price page', 'Newsletter']),
  ...orders('its name', 'en', HARBOR,
    ['Harbor lights, stop blinking at six.', 'Harbor lights', 'Harbor map'], ['Tell Harbor map to add the second pier.', 'Harbor map', 'Harbor lights'], ['Tell Site planner the gate can wait.', 'Site planner', 'Site painter'],
    ['Tell Site painter the gate can wait.', 'Site painter', 'Site planner'], ['Ask Ferry times about the first boat on Monday.', 'Ferry times', 'Harbor map'], ['Thyme should count the seeds again.', 'Thyme', 'Ferry times']),
  ...orders('its name', 'en', LEADS,
    ['Tell packIce Second Painter Lead to begin with the gate.', 'packIce Second Painter Lead', 'packIce First Painter Lead'], ['Tell Taster 3 to try the red one.', 'Taster 3', 'Taster 2'],
    ['Send that to Garden monitor seeds.', 'Garden monitor seeds', 'Ponies', '> It rains from four o\'clock on.']),
  ...orders('a part of it', 'en', SHOP,
    ['Tell the photos to use the big plate.', 'Menu photos', 'Price page'], ['Tell the menu one to stop.', 'Menu photos', 'Newsletter'], ['Prices should say per person.', 'Price page', 'Table booking'], ['Tell booking to allow eight people.', 'Table booking', 'Price page'],
    ['Tell the timer it is fine now.', 'Oven timer', 'Docs'], ['The letter needs a better title.', 'Newsletter', 'Docs'], ['Ask the docs one for the oven page.', 'Docs', 'Oven timer'], ['Let the table thing send me a test mail.', 'Table booking', 'Newsletter']),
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
]
