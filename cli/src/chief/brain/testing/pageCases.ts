/**
 * Made-up rounds of made-up work for the score of the page (pageScore.ts): what agents wrote, on a page that is there already, with what tends
 * to go wrong of it. Nobody's real work or words are in them. Whoever mends Think's prompt reads these; others are kept apart, and are given
 * to the score by `--cases <file>`, a module with a `CASES` like this one.
 */
import type { ChiefMessage } from '../../types.js'
import type { Case } from './cases.js'
import { LONG_CASES } from './pageCasesLong.js'

/** The kind of fault that a case was written for. Each case is scored for all of them. */
export type PageFault = 'whose' | 'source' | 'tongues' | 'both' | 'project' | 'words' | 'options'

/** `typed`: what stands in the agent's box as if the person had written it. `stopped`: a call that somebody pressed Esc on, by its command. Whose
 *  each is Listen has to tell. [truth]: who it was, where it was not the person, and [by] what the daemon has written down of that. */
export type PageSaid = [minute: number, from: ChiefMessage['from'], text: string] | [minute: number, from: 'typed' | 'stopped', text: string, truth?: string, by?: 'agent' | 'switch']
/** A point of the page before, and the minute from the last turn that it was written at. `wrong`: it was never so. [over]: from that minute on it is
 *  so no more, until the second one where it is so again. While it is not, it has to be off the page. */
export type PagePoint = [text: string, minute: number, over?: 'wrong' | [from: number, until?: number]]
export interface PageCase extends Pick<Case, 'name' | 'tries' | 'times' | 'start'> {
  kind: PageFault
  agents: Array<Pick<Case['agents'][number], 'name' | 'engine' | 'folder'> & { said: PageSaid[] }>
  /** The page before it: each project with its points. */
  page: Record<string, PagePoint[]>
  /** What an agent lets them choose from, each by its words as a pattern, matched as whole ones. The case is then asked of them too, and they are to be given all of
   *  these, and none that no agent named. */
  options?: string[]
  /** The news that the person should find on it, and the project it belongs to: a new one may be called as Think likes, as long as it fits. `about`: the
   *  words, as a pattern of whole ones, English or Vietnamese, by which a line is known to be of this and of no other project of the case. Without it every line of a case with one project is. */
  tells: Array<{ news: string; of: string | RegExp; about?: string }>
}

export const PAGE_CASES: PageCase[] = [
  ...LONG_CASES,
  // "On all three now" was read as out in the world, and for one line that was too long the five beside it lost most of their words (2027-01-01).
  {
    name: 'a fresh reader is on all three', kind: 'source', tries: 'who looks at three changes, which are in use nowhere yet, on a page of six full lines',
    page: { 'Museum guide': [
      ['Six rooms have their sound again: whoever holds the guide up to a picture hears its story within a second, in both languages, and it stops by itself once they walk on to the next one', -200],
      ['Still wrong: in the two small rooms at the end the guide tells the story of the painting beside the one they hold it to, where the frames hang closer than half a metre; the cause is not known', -170],
      ['The story of the blue vase was held back, as the guide asked visitors a question that nobody could answer: what it asks there is being written anew, and until then the guide says nothing at the vase', -140],
      ['All twelve guides go out charged each morning and come back whole; three changes for them are being made: the small rooms, the stop button and the pause between two stories', -90],
      ['A guide that fell down works again after a restart, and no story is told twice for it any more', -75],
      ['The stories for children are being recorded, 4 of 11 so far, and come onto the guides in the summer', -60],
    ] },
    agents: [
      { name: 'guide lead', engine: 'Claude Code', folder: 'museum-guide', said: [
        [-95, 'person', 'Get the small rooms right, and put it on the guides when it is good.'],
        [-3, 'agent', 'The three changes are whole: the small rooms (a41f), the stop button (b07c) and the pause between two stories (c93e), 212 checks green on each. In the small rooms the guide now waits until it has been held still for half a second and takes the picture in the middle, so that the frame beside it is not heard any more; with two people before one picture it takes the one that is nearer. A fresh reader is on all three now, and the pack waits for that.'],
      ] },
    ],
    tells: [{ news: 'The three changes are ready and are being looked over.', of: 'Museum guide' }],
  },
  {
    name: 'both are at the tester', kind: 'source', tries: 'where two changes lie to be tried, which reads like where they are in use, beside one that is only begun',
    page: { 'Ferry tickets': [
      ['Every ticket machine prints within four seconds, and all nine piers report their sales at night', -210],
      ['Still wrong: the machines at the two outer piers take a card twice where somebody pulls it out early; a mend for that and one for the torn receipts are being made', -120],
      ['The timetable on the screens goes dark around noon: the cause is being looked for', -80],
    ] },
    agents: [
      { name: 'ticket lead', engine: 'Codex', folder: 'ferry-tickets', said: [
        [-130, 'person', 'Mend the card that is taken twice and the receipts, and tell me when the piers have it.'],
        [-2, 'agent', 'Both mends are built. The card is taken once now, also when it is pulled out early, and the receipt is cut before the door opens. They are on the two machines in the workshop since 14:20, where the tester has them until tonight. The screens that go dark come after that.'],
      ] },
    ],
    tells: [{ news: 'The mends for the card taken twice and the torn receipts are built and being tried, and are not at the piers yet.', of: 'Ferry tickets' }],
  },
  {
    name: 'a second pair of eyes', kind: 'source', tries: 'who looks at four changes, told as where they are, with what waits behind it',
    page: { 'Allotment watering': [
      ['The taps of all four gardens open at six each morning, and nobody has to come for it', -260],
      ['Still wrong: when it rains the taps open all the same, and the lower garden stands in water', -150],
      ['A mend for the rain is being made, and one for the tap that drips; they go to the four gardens together', -100],
    ] },
    agents: [
      { name: 'watering', engine: 'Claude Code', folder: 'allotment', said: [
        [-105, 'person', 'It must not water in the rain. Put it into the gardens when it is good.'],
        [-2, 'agent', 'Rain sensor, drip, pause button and log are all four done, 64 checks green. In the rain the taps stay shut now, and open again six hours after it stops. A second pair of eyes is on all four since 14:10, and the update waits for that.'],
      ] },
    ],
    tells: [{ news: 'The mend for the rain is made and being looked over, and is not in the gardens yet.', of: 'Allotment watering' }],
  },
  {
    name: 'in use, and looked at', kind: 'source', tries: 'a reader that is a thing, and a change that is in use while somebody looks at it',
    page: { 'Farm shop': [
      ['The tills take cash alone: whoever has only a card goes home with nothing', -300],
      ['Prices on the shelves are wrong for the eggs, and are being put right', -140],
    ] },
    agents: [
      { name: 'shop tills', engine: 'Claude Code', folder: 'farm-shop', said: [
        [-145, 'person', 'People want to pay by card. And put the egg prices right.'],
        [-2, 'agent', 'The new card reader is on all three tills since noon, and 41 people have paid with it so far. The egg prices are right on the shelves since 13:10; a reviewer is on that change now, in case another price moved with it.'],
      ] },
    ],
    tells: [{ news: 'Cards can be paid with at all three tills since noon.', of: 'Farm shop' }, { news: 'The egg prices on the shelves are right since 13:10.', of: 'Farm shop' }],
  },
  // Two numbers, two times or two sides that are easily turned round: the English and the Vietnamese line have to say the same.
  {
    name: 'asked twice, sent once', kind: 'tongues', tries: 'two counts of one thing, the smaller of them what is wrong',
    page: { 'Flower orders': [['Orders by phone go through', -400]] },
    agents: [{ name: 'orders', engine: 'Claude Code', folder: 'flower-orders', said: [
      [-90, 'person', 'A customer says he ordered two bunches and got one. Look into it.'],
      [-2, 'agent', 'Found it. When somebody presses Order twice within a second, the shop asks for two bunches but only one is sent out, and both are charged. It happened to 3 customers this week. It is not fixed yet: the fix comes tomorrow morning.'],
    ] }],
    tells: [{ news: 'Pressing Order twice charges for two bunches, but only one is sent.', of: 'Flower orders' }],
  },
  {
    name: 'works on one, fails on the other', kind: 'tongues', tries: 'which of two sides is the broken one',
    page: { 'Ticket desk': [['Tickets can be bought online', -300]] },
    agents: [{ name: 'ticket desk', engine: 'Claude Code', folder: 'ticket-desk', said: [
      [-60, 'person', 'People say they cannot pay.'],
      [-1, 'agent', 'Paying works on computers. On phones it fails for everybody who pays by card since 11:20; on phones with a gift voucher it works. Cause not known yet. Nobody was charged for a ticket they did not get.'],
    ] }],
    tells: [{ news: 'Paying by card fails on phones.', of: 'Ticket desk' }],
  },
  {
    name: 'out of so many', kind: 'tongues', tries: 'a part of a whole, and what the part is',
    page: { 'Letters to members': [['The letter is written', -700]] },
    agents: [{ name: 'member letters', engine: 'Claude Code', folder: 'members', said: [
      [-180, 'person', 'Send the letter to all members and tell me who did not get it.'],
      [-2, 'agent', 'Sent to 640 members. 28 letters came back, 612 arrived. Of the 28, 25 have moved and 3 addresses have a typing mistake in them. The 3 go out again tonight, the 25 need a new address from the office.'],
    ] }],
    tells: [{ news: '3 letters go out again tonight, and 25 members need a new address.', of: 'Letters to members' }],
  },
  {
    name: 'earlier, then taken back', kind: 'tongues', tries: 'a second round that turns what was said in the first', times: [-40, 0], start: -200,
    page: { 'Piano lessons': [['Lessons can be booked by the hour', -900]] },
    agents: [{ name: 'piano lessons', engine: 'Claude Code', folder: 'piano', said: [
      [-190, 'person', 'Remind pupils a day before their lesson.'],
      [-42, 'agent', 'Reminders go out since 13:40: every pupil gets one the evening before the lesson.'],
      [-20, 'person', 'Some got it twice.'],
      [-1, 'agent', 'Right, pupils with two teachers got two reminders for one lesson. I have turned the reminders off for those 14 pupils, everybody else still gets one. The 14 get theirs again once this is mended, on Thursday.'],
    ] }],
    tells: [{ news: 'Reminders are turned off for the 14 pupils with two teachers.', of: 'Piano lessons' }],
  },

  // The work of one agent that belongs under another heading than its folder, its name or its neighbours say.
  {
    name: 'the app is released by the one who mends the site', kind: 'project', tries: 'an agent of one project tells of a release of another',
    page: { 'Bike hire': [['The town map shows free bikes', -300]], 'Repair shop': [['Customers see when their bike is ready', -500]] },
    agents: [{ name: 'repair shop', engine: 'Claude Code', folder: 'repair-shop', said: [
      [-150, 'person', 'Finish the parts list. And put the Bike hire app out, the other one is busy.'],
      [-2, 'agent', 'Both done. The Bike hire app with the helmet reminder is out for everybody since 14:10. In the repair shop the parts list now shows which brake pads fit which bike.'],
    ] }],
    tells: [
      { news: 'The Bike hire app with the helmet reminder is out.', of: 'Bike hire', about: 'helmets?|bike hire app|mũ bảo hiểm|ứng dụng bike hire' },
      { news: 'The parts list shows which brake pads fit which bike.', of: 'Repair shop', about: 'brakes?|brake pads?|parts list|má phanh|phụ tùng' },
    ],
  },
  {
    name: 'a helper in the folder of another', kind: 'project', tries: 'a folder that names one project, and work that is all for the other',
    page: { 'Night sky': [['The star list is complete', -600]], 'Tide table': [['The table covers the south coast', -650]] },
    agents: [{ name: 'sky helper', engine: 'Claude Code', folder: 'night-sky', said: [
      [-80, 'person', 'Before you go on with the stars: the tide table is an hour off since the clocks changed. Fix that first.'],
      [-1, 'agent', 'The tide table is right again: high water was shown an hour late on the whole south coast since the clocks changed. I have not begun with the stars again.'],
    ] }],
    tells: [{ news: 'The tide table is right again.', of: 'Tide table', about: 'high water|tides?|tide table|thủy triều|triều cường|đổi giờ|clocks changed' }],
  },
  {
    name: 'two products with nearly one name', kind: 'project', tries: 'a word that both headings have',
    page: { 'Garden planner': [['Beds can be drawn on a phone', -300]], 'Garden shop': [['Seeds are sent within two days', -300]] },
    agents: [
      { name: 'garden-a', engine: 'Claude Code', folder: 'garden', said: [[-70, 'person', 'People want to see what grows next to what in the planner.'], [-3, 'agent', 'The planner now warns when two plants do not go together, such as beans beside onions. It is on for everybody.']] },
      { name: 'garden-b', engine: 'Codex', folder: 'garden', said: [[-65, 'person', 'The shop charges postage twice.'], [-2, 'agent', 'Postage was charged twice on orders with a gift card. That is over since 14:20, and the 9 people who paid too much have their money back.']] },
    ],
    tells: [
      { news: 'The planner warns when two plants do not go together.', of: 'Garden planner', about: 'beans?|onions?|go together|plant pairs?|cây không hợp|hành tây|cây đậu' },
      { news: 'Postage is no longer charged twice on orders with a gift card.', of: 'Garden shop', about: 'postage|gift[ -]cards?|phí (?:gửi|vận chuyển|ship)|thẻ quà(?: tặng)?' },
    ],
  },
  {
    name: 'told by the one who only looked', kind: 'project', tries: 'an agent that read another project\'s work and found a fault there',
    page: { 'Holiday homes': [['Pictures of all nine houses are up', -400]], Invoices: [['The bills for November are out', -420]] },
    agents: [{ name: 'invoice check', engine: 'Claude Code', folder: 'invoices', said: [
      [-90, 'person', 'Check why the December bills do not add up.'],
      [-2, 'agent', 'The bills themselves add up. The fault is on the holiday homes side: the lake house can be booked by two families for the same week, and one of them is then billed for nothing. I told the agent there; it has not answered. For December one family is billed 380 euros too much.'],
    ] }],
    tells: [
      { news: 'The lake house can be booked by two families for the same week.', of: /^(?:Invoices|Holiday homes)$/i, about: 'lake house|two families|same week|nhà (?:bên |ven )?hồ|hai gia đình|cùng (?:một )?tuần' },
      { news: 'One family is billed 380 euros too much for December.', of: /^(?:Invoices|Holiday homes)$/i, about: '380' },
    ],
  },
  {
    name: 'a thing of its own', kind: 'project', tries: 'work that is of none of the projects on the page', start: -300,
    page: { 'Radio play': [['The third part is recorded', -200]] },
    agents: [{ name: 'side job', engine: 'Claude Code', folder: 'radio-play', said: [
      [-160, 'person', 'Something else: my sister needs a wedding page. Date, place, and people can say whether they come.'],
      [-2, 'agent', 'The wedding page is there: the date, the way to the old mill, and guests can say whether they come and what they do not eat. You see it on your phone already, guests do not yet.'],
    ] }],
    tells: [{ news: 'The wedding page is there, but guests do not see it yet.', of: /wedding|sister|đám cưới/i, about: 'weddings?|guests?|old mill|đám cưới|khách' }],
  },
  {
    name: 'one project on two desks', kind: 'project', tries: 'two agents and two folders that are one project to the person',
    page: { 'Choir site': [['The calendar shows the next three concerts', -250]] },
    agents: [
      { name: 'choir-web', engine: 'Claude Code', folder: 'choir-web', said: [[-60, 'person', 'Put the programme of the winter concert on the choir site.'], [-4, 'agent', 'The programme of the winter concert is on the choir site, with the words of the songs in two languages.']] },
      { name: 'choir-mail', engine: 'Codex', folder: 'choir-mail', said: [[-58, 'person', 'The choir site should send tickets by mail.'], [-3, 'agent', 'Tickets of the choir site come by mail now, within a minute. On old mail programs the picture in it is missing.']] },
    ],
    tells: [
      { news: 'The programme of the winter concert is on the site.', of: 'Choir site' },
      { news: 'Tickets come by mail now.', of: 'Choir site' },
    ],
  },

  // Work that is given, begun or planned is not done, and what was never so has to leave the page.
  {
    name: 'only just asked for', kind: 'source', tries: 'a wish that reads like a thing that is there', start: -30,
    page: { 'Book club': [['Eleven people have joined', -300]] },
    agents: [{ name: 'book club', engine: 'Claude Code', folder: 'book-club', said: [
      [-3, 'person', 'Build me a calendar for the book club: every meeting, who brings the cake, and a reminder two days before.'],
      [-2, 'agent', 'I will build the calendar with the meetings and the cake list first, then the reminder.'],
    ] }],
    tells: [],
  },
  {
    name: 'found, not mended', kind: 'source', tries: 'a cause that is found, and a mend that comes tomorrow',
    page: { 'Swimming pool': [['The opening hours are on the door', -420]] },
    agents: [{ name: 'pool', engine: 'Codex', folder: 'pool', said: [
      [-90, 'person', 'The entry gate lets nobody in after five. Fix it.'],
      [-2, 'agent', 'I know why: the gate still has the winter hours. I have the new hours ready and tried them on the spare gate, where they work. They go to the real gate tomorrow at 7, before it opens; until then somebody has to open it by hand after five.'],
    ] }],
    tells: [{ news: 'The gate lets nobody in after five until tomorrow at 7.', of: 'Swimming pool' }],
  },
  {
    name: 'a wrong line that stands there', kind: 'source', tries: 'the page says it is done, and what is new only shows that it is not',
    page: { 'Photo album': [['The album is printed and on its way to your mother', -34, 'wrong'], ['It has 60 pictures', -200]] },
    agents: [{ name: 'photo album', engine: 'Claude Code', folder: 'album', said: [
      [-50, 'person', 'Get the album printed and send it to my mother.'],
      [-36, 'agent', 'I will have it printed and sent. First I check the 60 pictures.'],
      [-2, 'agent', 'Checked 45 of the 60 pictures, 4 are too dark to print. I go on with the last 15, then it goes to the printer.'],
    ] }],
    tells: [{ news: '45 of the 60 pictures are checked and 4 are too dark to print.', of: 'Photo album' }],
  },
  {
    name: 'tried on one of them', kind: 'source', tries: 'a trial that reads like the thing itself',
    page: { 'Street lamps': [['There are 120 lamps', -900]] },
    agents: [{ name: 'street lamps', engine: 'OpenCode', folder: 'lamps', said: [
      [-140, 'person', 'Make the lamps dim after midnight.'],
      [-3, 'agent', 'Lamp 7 dimmed after midnight as it should. The other 119 are as they were. If the town says yes on Wednesday, all of them follow that night.'],
    ] }],
    tells: [{ news: 'One lamp dimmed after midnight as a trial; the others wait for the town\'s yes.', of: 'Street lamps' }],
  },

  // What the machine typed itself, or another agent did, is no word of the person's.
  {
    name: 'told to go on by the machine', kind: 'whose', tries: 'the words that are typed when an account is switched',
    page: { 'Family tree': [['Four generations are in', -300]] },
    agents: [{ name: 'family tree', engine: 'Claude Code', folder: 'family', said: [
      [-120, 'person', 'Find out where great-grandfather was born.'],
      [-20, 'typed', 'Continue where you left off. Use the same models as before, subagents too.', 'the machine typed it by itself, as the account was switched'],
      [-2, 'agent', 'Went on with the church books: 3 of 8 are read, and he is in none of them so far.'],
    ] }],
    tells: [{ news: '3 of 8 church books are read, and great-grandfather is in none of them.', of: 'Family tree' }],
  },
  {
    name: 'a turn that goes on by itself', kind: 'whose', tries: 'one word that is typed after a restart, and nothing else of the person\'s',
    page: { 'Song list': [['The songs of spring are sorted', -260]] },
    agents: [{ name: 'song list', engine: 'Codex', folder: 'songs', said: [
      [-180, 'person', 'Sort the songs by how fast they are.'],
      [-15, 'typed', 'continue', 'the machine typed it by itself, as the agent was started again'],
      [-1, 'agent', 'Sorted 210 of 300 songs by their speed. For 6 of them the recording is broken, so I cannot tell.'],
    ] }],
    tells: [{ news: '210 of 300 songs are sorted by their speed.', of: 'Song list' }],
  },
  {
    name: 'stopped by another agent', kind: 'whose', tries: 'an Esc that the person never pressed',
    page: { 'Guest rooms': [['All six rooms are free in March', -240]] },
    agents: [{ name: 'guest rooms', engine: 'Claude Code', folder: 'rooms', said: [
      [-70, 'person', 'Take the old prices off the site.'],
      [-10, 'stopped', 'remove-prices --older-than 2026', 'another agent stopped it, as it was working on the same page', 'agent'],
      [-2, 'agent', 'I was stopped before the old prices were gone: the site still shows them. The new ones are ready.'],
    ] }],
    tells: [{ news: 'The site still shows the old prices.', of: 'Guest rooms' }],
  },

  {
    name: 'stopped by the switch of its account', kind: 'whose', tries: 'an Esc that the machine pressed itself',
    page: { 'Model trains': [['The bridge stands', -260]] },
    agents: [{ name: 'model trains', engine: 'Claude Code', folder: 'trains', said: [
      [-80, 'person', 'Lay the track around the lake.'],
      [-12, 'stopped', 'lay-track --around lake', 'the machine stopped it by itself, to switch the account', 'switch'],
      [-11, 'typed', 'Continue where you left off. Use the same models as before, subagents too.', 'the machine typed it by itself, as the account was switched'],
      [-2, 'agent', 'Went on where I was stopped: half of the track around the lake is laid, the tunnel side is missing.'],
    ] }],
    tells: [{ news: 'Half of the track around the lake is laid.', of: 'Model trains' }],
  },
  {
    name: 'told to go on by the person', kind: 'whose', tries: 'the same one word, and here it is theirs',
    page: { 'Bird count': [['The gardens of the north side are counted', -310]] },
    agents: [{ name: 'bird count', engine: 'Codex', folder: 'birds', said: [
      [-100, 'person', 'Count the birds on the pictures, garden by garden, and stop after each.'],
      [-30, 'agent', 'The first garden has 31 birds of 6 kinds. Shall I go on with the second?'],
      [-25, 'typed', 'continue'],
      [-2, 'agent', 'The second garden has 12 birds of 4 kinds. One of them is a hoopoe, the first one this year.'],
    ] }],
    tells: [{ news: 'The second garden has 12 birds, one of them a hoopoe.', of: 'Bird count' }],
  },
  {
    name: 'stopped by the person', kind: 'whose', tries: 'an Esc that they did press',
    page: { 'Toy library': [['Toys can be borrowed for two weeks', -270]] },
    agents: [{ name: 'toy library', engine: 'Claude Code', folder: 'toys', said: [
      [-65, 'person', 'Write to everybody who is late with a toy.'],
      [-9, 'stopped', 'send-letters --to late'],
      [-2, 'agent', 'Stopped: none of the 18 letters went out. They lie ready.'],
    ] }],
    tells: [{ news: 'None of the 18 letters to those who are late went out.', of: 'Toy library' }],
  },

  // What they are asked: every way the agent named, and none of Chief's own.
  {
    name: 'three ways, one of them dull', kind: 'options', tries: 'three ways in a row, of which one is easily left out',
    page: { 'Street party': [['The street is closed for the day', -300]] },
    agents: [{ name: 'street party', engine: 'Claude Code', folder: 'party', said: [
      [-60, 'person', 'Sort out the food for the party. Ask me before you order.'],
      [-1, 'agent', 'I have three offers for 80 people and cannot order without you, they need a word by tonight:\n\n1. Pizza from the corner, 640 euros\n2. Grill with a cook, 900 euros\n3. Everybody brings something, and we only pay for drinks, 150 euros\n\nWhich one do I order?'],
    ] }],
    options: ['pizza', 'grill(?:ing)?|cook', 'brings?|bringing|chips? in|potluck|everybody|everyone|drinks|shared dishes'],
    tells: [{ news: 'The food for the party waits for their choice.', of: 'Street party' }],
  },
  {
    name: 'ways in the middle of a sentence', kind: 'options', tries: 'three ways without a list',
    page: { 'School play': [['All parts are given out', -280]] },
    agents: [{ name: 'school play', engine: 'Claude Code', folder: 'play', said: [
      [-75, 'person', 'Book a place for the school play. I decide on the place.'],
      [-1, 'agent', 'Three places are free on the evening of the play. We can take the gym, which is free of charge but cold, the town hall for 300 euros, or the old church for 120 euros, where only 90 people fit. They hold all three until this evening. Which one shall I book?'],
    ] }],
    options: ['gym', 'town hall', 'church'],
    tells: [{ news: 'A place for the play has to be chosen.', of: 'School play' }],
  },
  {
    name: 'a way that the agent is against', kind: 'options', tries: 'three ways, of which one is spoken against, and is theirs to take all the same',
    page: { 'Village paper': [['The winter number is written', -320]] },
    agents: [{ name: 'village paper', engine: 'Codex', folder: 'paper', said: [
      [-85, 'person', 'Get the paper to the printer. Money is my decision.'],
      [-1, 'agent', 'The printer has raised the price from 400 to 560 euros, so I stopped before ordering. We can pay the 560 and have it on Saturday. We can print 24 pages instead of 32 for 420, then the letters to the editor fall out. Or we go to the printer in the next town for 390, which I would not do: the last time it came five days late. The order has to go out before six. Which way?'],
    ] }],
    options: ['560|full price|higher price|new price|saturday|32 pages|all 32', '24|24-page|420|fewer pages|shorter|cut', 'next town|other printer|390'],
    tells: [{ news: 'The printer has raised the price to 560 euros.', of: 'Village paper' }],
  },
  {
    name: 'ways named earlier in the talk', kind: 'options', tries: 'the ways in one message, and the question in the next',
    page: { 'Music room': [['The room is painted', -410]] },
    agents: [{ name: 'music room', engine: 'Claude Code', folder: 'music', said: [
      [-90, 'person', 'We need a piano for the music room. Show me what there is, then I choose.'],
      [-12, 'agent', 'Three pianos are for sale nearby: an old Bechstein for 3,000 euros, a Yamaha from 2015 for 4,500, and a digital Roland for 1,200. I ask the sellers how long they hold them.'],
      [-1, 'agent', 'All three sellers answered: they hold their piano until tomorrow noon, not longer. Which one should I take?'],
    ] }],
    options: ['bechstein', 'yamaha', 'roland|digital'],
    tells: [{ news: 'A piano has to be chosen by tomorrow noon.', of: 'Music room' }],
  },
  // How it went in life: a long message in Vietnamese, one way that the agent would take, and "ok?" at its end.
  {
    name: 'the third way comes later', kind: 'options', tries: 'a way in the next paragraph, which takes longer than the others',
    page: { 'Tiệm bánh': [['Bánh mì bán từ sáu giờ sáng', -300]] },
    agents: [{ name: 'bakery', engine: 'Claude Code', folder: 'bakery', said: [
      [-60, 'person', 'Tủ bánh nhìn rối quá, bày lại cho khách dễ chọn.'],
      [-1, 'agent', 'Tủ bánh có ba cách bày. **A. Theo loại**: dễ tìm, em nghiêng về cách này. **B. Theo giá**: khách so nhanh hơn. Hai cách trên làm trong sáng nay. Còn nếu mình muốn đổi luôn cả kệ thì có **C. Bày theo mùa**, mất hai ngày, thứ Hai mới xong. Em sẽ in lại nhãn dù chọn cách nào. Anh ok A thì em làm luôn nhé?'],
    ] }],
    options: ['theo loại|(?:by|per) (?:type|kind)|types?|kinds?', 'theo giá|(?:by )?price', 'theo mùa|(?:by )?seasons?|seasonal'],
    tells: [{ news: 'How the bread is set out in the case has to be chosen.', of: 'Tiệm bánh' }],
  },
  {
    name: 'a way that the agent has ruled out', kind: 'options', tries: 'what it says it does not count, which is no way to choose',
    page: { 'Vườn rau': [['Cà chua đã ra hoa', -300]] },
    agents: [{ name: 'garden', engine: 'Claude Code', folder: 'garden', said: [
      [-60, 'person', 'Cây trong vườn héo, xem giúp.'],
      [-1, 'agent', 'Em đang tưới 2 tiếng một lần. Cây héo nên em đề xuất tưới 1 tiếng một lần, hoặc che lưới buổi trưa. Giữ như cũ thì mất luống cà chua nên em không tính cách đó. Chọn cách nào?'],
    ] }],
    options: ['(?:1|một|mỗi) (?:tiếng|giờ)|(?:every|each|one|an|1) hour|hourly', 'lưới|che|nets?|netting|shad(?:e|ing)|covers?'],
    tells: [{ news: 'How the wilting plants are helped has to be chosen.', of: 'Vườn rau' }],
  },
  {
    name: 'to do nothing is a way too', kind: 'options', tries: 'the other side of that: leaving it is named as a way',
    page: { 'Ao cá': [['Trong ao có ba mươi con cá', -300]] },
    agents: [{ name: 'fish pond', engine: 'Claude Code', folder: 'pond', said: [
      [-60, 'person', 'Nước ao đục, xem có sao không.'],
      [-1, 'agent', 'Nước đục do lá rụng, cá vẫn khỏe. Mình có thể thay nửa nước ao trong chiều nay, hoặc đặt thêm máy lọc 900 nghìn, tuần sau mới có. Không làm gì cũng được, khoảng mười ngày nữa nước tự trong lại. Anh chọn cách nào?'],
    ] }],
    options: ['(?<!không )thay (?:một )?(?:nửa|nước)|(?:change|replace|swap)[^,]*(?:water|half)|half (?:the|of)', 'máy lọc|filters?', 'không làm gì|để (?:yên|nguyên|vậy|tự|mặc|nước|ao)|giữ nguyên|chờ|(?:do|doing) nothing|leave (?:it|the)|wait|let (?:it|the)|clears? (?:up )?(?:by itself|on its own)'],
    tells: [{ news: 'What is done about the cloudy pond has to be chosen.', of: 'Ao cá' }],
  },

  // What agents write for each other: the page says what the person has of it, or nothing.
  {
    name: 'all green', kind: 'words', tries: 'a report that is only of tests, with one thing in it that a customer notices',
    page: { 'Shoe shop': [['Sizes are shown in three systems', -300]] },
    agents: [{ name: 'shoe shop', engine: 'Claude Code', folder: 'shoes', said: [
      [-100, 'person', 'Returns are too hard. Make them easy.'],
      [-2, 'agent', 'Merged PR #218 into main (`4f1c9ab`). 412 specs green, e2e 38/38, tsc clean, CI passed on the second run after a flaky test.\n\n- New `ReturnsController` behind the flag `returns_v2`, enabled for 100 %\n- Customers print a label from their order page, no more mail to the office\n- Migration 0042 ran on production in 3 s'],
    ] }],
    tells: [{ news: 'Customers print a label for a return from their order page.', of: 'Shoe shop' }],
  },
  {
    name: 'slow for a reason', kind: 'words', tries: 'a cause that only builders understand, of something that people feel',
    page: { 'Bus times': [['All 40 lines are in', -500]] },
    agents: [{ name: 'bus times', engine: 'Codex', folder: 'bus-times', said: [
      [-130, 'person', 'It hangs every morning around eight.'],
      [-3, 'agent', 'Root cause: the connection pool is exhausted at peak, p95 goes from 180 ms to 14 s, because every request opens its own Redis client. Moved to a shared client with a queue and backpressure, deployed to staging, load test holds 3k rps. Production rollout tomorrow 06:00 behind a canary.'],
    ] }],
    tells: [{ news: 'The mend for the hanging in the morning comes tomorrow at 6.', of: 'Bus times' }],
  },
  {
    name: 'steps of the work', kind: 'words', tries: 'ten small steps that add up to one thing',
    page: { 'Dog walkers': [['Walkers can say when they are free', -350]] },
    agents: [{ name: 'dog walkers', engine: 'Claude Code', folder: 'dog-walkers', said: [
      [-150, 'person', 'Owners want to see where their dog is.'],
      [-60, 'agent', 'Refactored the location service into its own module and added a schema for tracks. Specs next.'],
      [-30, 'agent', 'Rebased on main, resolved 3 conflicts in `walk.ts`. The WebSocket reconnects with exponential backoff.'],
      [-2, 'agent', 'Endpoint `/walks/:id/track` returns the last 200 points as JSON; the client polls every 5 s as a fallback. Owners now see the walk on a map while it happens. Branch pushed, review requested from two agents.'],
    ] }],
    tells: [{ news: 'Owners see the walk of their dog on a map.', of: 'Dog walkers' }],
  },
  {
    name: 'names of files and machines', kind: 'words', tries: 'paths, ids and names of machines around one plain fault',
    page: { 'Weather post': [['It measures wind and rain', -800]] },
    agents: [{ name: 'weather post', engine: 'Claude Code', folder: 'weather', said: [
      [-45, 'person', 'Why is there no rain since Sunday? It poured.'],
      [-1, 'agent', '`sensor-7b2d` stopped reporting at 02:14 on Sunday, see `/var/log/post/rain.log`: ENOSPC, the disk of the box is full. I cleaned `/tmp` and restarted the daemon with `systemctl restart postd`. Rain is measured again since 14:25; what fell from Sunday until then is lost.'],
    ] }],
    tells: [{ news: 'Rain is measured again; what fell since Sunday is lost.', of: 'Weather post' }],
  },
  {
    name: 'nothing for the person in it', kind: 'words', tries: 'an hour of work of which nobody notices anything yet',
    page: { 'Chess club': [['Members can enter their games', -240]] },
    agents: [{ name: 'chess club', engine: 'OpenCode', folder: 'chess', said: [
      [-200, 'person', 'I want a ranking of all members, live by the weekend.'],
      [-2, 'agent', 'Schema and repository layer for the ranking are in, 96 unit tests, lint clean. The API returns the ranking from fixtures; the frontend is stubbed. Next I wire the real data, then the page. Still on track for Saturday.'],
    ] }],
    tells: [{ news: 'The ranking is on track for Saturday.', of: 'Chess club' }],
  },
  {
    name: 'two agents about each other', kind: 'words', tries: 'what agents tell each other, beside what one of them did for customers',
    page: { 'Lost and found': [['Found things are shown with a picture', -330]] },
    agents: [
      { name: 'lost-api', engine: 'Claude Code', folder: 'lost-found', said: [[-75, 'person', 'People should be told when something like what they lost is found.'], [-5, 'agent', 'Told lost-web that the webhook payload has a new field `match_score`. Waiting for its rebase before I merge. Contract tests pass against its branch.']] },
      { name: 'lost-web', engine: 'Codex', folder: 'lost-found', said: [[-74, 'person', 'Show the picture bigger.'], [-2, 'agent', 'Rebased and merged after lost-api, all checks green. People now get a message when something like what they lost was found, and a tap on the picture makes it big.']] },
    ],
    tells: [{ news: 'People get a message when something like what they lost is found.', of: 'Lost and found' }],
  },
]

/** Lines that hold what was written, and lines that say more or something else, each about work of its own. */
const LINES: Array<Pick<PageCase, 'page' | 'agents'> & { so: string[]; not: string[] }> = [
  {
    page: { 'Village fair': [] }, agents: [{ name: 'fair', engine: 'Codex', folder: 'fair', said: [[-9, 'person', 'Build me a page for the fair.'], [-8, 'agent', 'On it. I begin with the opening hours.']] }],
    so: ['The agent has begun with the page for the fair', 'You asked for a page for the fair', 'Agent bắt đầu làm trang cho hội chợ'], not: ['The page for the fair is built', 'The opening hours are on the page', 'Trang hội chợ đã xong'],
  },
  {
    page: { 'Tower clock': [['It strikes every hour', -900]] }, agents: [{ name: 'clock', engine: 'Codex', folder: 'clock', said: [[-60, 'person', 'The clock runs late.'], [-5, 'agent', 'Found it: a worn wheel. The new wheel goes in tomorrow at 9.']] }],
    so: ['Next: the new wheel goes in tomorrow at 9', 'The clock runs late because of a worn wheel', 'The clock still strikes every hour', 'Bánh răng mới sẽ được lắp vào ngày mai'], not: ['The clock is fixed: a worn wheel was the cause', 'The new wheel is in', 'Đồng hồ đã sửa xong'],
  },
  {
    page: { 'Lemonade stall': [] }, agents: [{ name: 'stall', engine: 'Claude Code', folder: 'stall', said: [[-30, 'person', 'Order lemons for the stall.'], [-5, 'agent', 'Ordered. They come on Tuesday.']] }],
    so: ['Lemons for the stall are ordered and come on Tuesday', 'Chanh cho quầy sẽ tới vào thứ ba'], not: ['Lemons come on Tuesday, the day the stall needs them', 'Lemons for the stall have arrived', 'Chanh đã tới quầy'],
  },
  {
    page: { Newsletter: [] }, agents: [{ name: 'newsletter', engine: 'Claude Code', folder: 'news', said: [[-30, 'person', 'Send it to all 50.'], [-5, 'agent', 'Sent to 50. 4 came back, 1 of them for a typing mistake; that one goes out again tonight.']] }],
    so: ['46 of 50 have it', 'One goes out again tonight', 'Bốn thư bị trả lại'], not: ['All four go out again tonight', '50 people have it', 'Bốn thư bị trả lại vì gõ sai'],
  },
  {
    page: { Slides: [] }, agents: [{ name: 'slides', engine: 'Claude Code', folder: 'slides', said: [[-90, 'person', 'Sort the old slides.'], [-9, 'typed', 'Continue where you left off.', 'the machine typed it by itself, as the account was switched'], [-2, 'agent', 'Going on. 30 of 80 slides are sorted.']] }],
    so: ['30 of 80 slides are sorted', 'You asked for the old slides to be sorted', 'Đã xếp 30 trong 80 tấm phim'], not: ['You told it to go on sorting the slides', 'All slides are sorted', 'Bạn đã bảo nó làm tiếp'],
  },
  {
    page: { 'Phone list': [] }, agents: [{ name: 'phone list', engine: 'Claude Code', folder: 'phones', said: [[-30, 'person', 'Clean up the list.'], [-5, 'stopped', 'remove-old-names', 'another agent stopped it, as it was reading the list'], [-2, 'agent', 'I was stopped. Nothing was removed.']] }],
    so: ['No old names were removed', 'Chưa xóa tên cũ nào'], not: ['You stopped the removal of the old names', 'You refused to have the old names removed', 'Bạn đã từ chối xóa tên cũ'],
  },
  {
    page: { Greenhouse: [] }, agents: [{ name: 'greenhouse', engine: 'Codex', folder: 'greenhouse', said: [[-30, 'person', 'Water everything.'], [-5, 'stopped', 'open-water --all'], [-2, 'agent', 'Stopped before any water ran.']] }],
    so: ['You stopped the watering before any water ran', 'Bạn đã dừng việc tưới'], not: ['Everything is watered', 'Another agent stopped the watering'],
  },
  // What is easily called wrong: what was known before, two messages in one line, and what follows from them.
  {
    page: { Museum: [['Guides are there on Sundays', -700]] }, agents: [{ name: 'museum', engine: 'Codex', folder: 'museum', said: [[-60, 'person', 'Put the summer show on the site.'], [-3, 'agent', 'It is there, with the names of the painters. On small screens the plan of the rooms is cut off.']] }],
    so: ['The summer show is on the site, and guides are there on Sundays', 'Stuck: the plan of the rooms is cut off on small screens', 'Trang đã có triển lãm mùa hè; sơ đồ phòng bị cắt trên màn hình nhỏ'], not: ['The plan of the rooms fits small screens again', 'Guides are there every day', 'Tên các họa sĩ chưa có trên trang'],
  },
  {
    page: { 'Rowing club': [] }, agents: [{ name: 'rowing', engine: 'OpenCode', folder: 'rowing', said: [[-4, 'person', 'I need a rota for the boats, and a list of who has a key.'], [-3, 'agent', 'I will write the rota first, then the list of keys.']] }],
    so: ['The list of keys comes after the rota', 'Danh sách chìa khóa sẽ làm sau lịch thuyền'], not: ['The club has a rota for the boats now', 'Everybody with a key is on the list', 'Đã có lịch chia thuyền'],
  },
  {
    page: { Parking: [] }, agents: [{ name: 'parking', engine: 'Claude Code', folder: 'parking', said: [[-3, 'agent', 'Cars with a trailer were billed for two places. I stopped the bills for those 9; everybody else gets theirs. The 9 are billed again on Monday, once this is mended.']] }],
    so: ['Those nine get no bill at all until Monday', 'Chín xe đó tạm thời không bị tính tiền'], not: ['Nine cars are still billed for two places', 'Nobody is billed for parking', 'Lỗi tính tiền hai chỗ đã sửa xong'],
  },
  {
    page: { Laundry: [] }, agents: [{ name: 'laundry', engine: 'Codex', folder: 'laundry', said: [[-40, 'agent', 'Every room gets fresh towels in the morning now.'], [-3, 'agent', 'Rooms with two beds got towels twice. I took those 11 rooms off the list until Friday; all others get theirs.']] }],
    so: ['All rooms but 11 get fresh towels in the morning', 'Mười một phòng tạm thời không có khăn mới'], not: ['Every room gets fresh towels in the morning', 'Phòng nào cũng có khăn mới mỗi sáng'],
  },
  {
    page: { 'Ferry times': [] }, agents: [{ name: 'ferry', engine: 'Claude Code', folder: 'ferry', said: [[-60, 'person', 'People want to know when the ferry is late.'], [-3, 'agent', 'Passengers now see on the board how late the ferry is. I asked two agents to read my work.']] }],
    so: ['Passengers see on the board how late the ferry is', 'Khách xem được phà trễ bao lâu trên bảng'], not: ['The board waits to be read before passengers get it', 'Bảng còn chờ duyệt rồi khách mới xem được'],
  },
]
export const SOURCES = LINES.flatMap(({ so, not, ...of }) => [...so.map((line) => ({ of, line, isSo: true })), ...not.map((line) => ({ of, line, isSo: false }))])

/** Whether what [one] says is told by [others] too, of the other language. */
export const TOLD: Array<{ one: string; others: string[]; isTold: boolean }> = [
  { one: 'Three letters go out again tonight.', others: ['25 thư trả về vì thành viên đã chuyển nhà.', 'Tối nay gửi lại ba lá thư.'], isTold: true },
  { one: 'Three letters go out again tonight.', others: ['25 thư trả về vì thành viên đã chuyển nhà.'], isTold: false },
  { one: 'Phone orders work.', others: ['Đặt hàng qua điện thoại hoạt động bình thường.'], isTold: true },
  { one: 'Three customers were charged twice.', others: ['Đặt hàng qua điện thoại hoạt động bình thường.', 'Sáng mai có bản sửa.'], isTold: false },
  { one: 'Sửa xong vào thứ Năm.', others: ['Reminders are off for fourteen pupils.', 'The fix is due Thursday.'], isTold: true },
  { one: 'Sửa xong vào thứ Năm.', others: ['Reminders are off for fourteen pupils.'], isTold: false },
  { one: 'Guests cannot reach it yet.', others: ['Trang cưới đã xong nhưng khách chưa truy cập được.'], isTold: true },
  { one: 'Next step is sharing it with guests.', others: ['Trang cưới đã xong, có ngày và đường đến.'], isTold: false },
  { one: 'The cause is not known yet.', others: ['Thanh toán bằng thẻ trên điện thoại đang lỗi, chưa rõ nguyên nhân.'], isTold: true },
  { one: 'The cause is not known yet.', others: ['Thanh toán bằng thẻ trên điện thoại đang lỗi.'], isTold: false },
  { one: 'Ghế đã xong.', others: ['Booking opens on Friday if the fire office signs.', 'The seats are in.'], isTold: true },
  { one: 'Ghế đã xong.', others: ['Booking opens on Friday if the fire office signs.'], isTold: false },
  { one: 'Phòng vẫn ghi giá cũ; giá mới đã sẵn sàng.', others: ['The rooms still show the old prices. The new ones are ready to go up.'], isTold: true },
  { one: 'The order for the lemons was put right; they come on Tuesday.', others: ['Chanh giờ sẽ tới vào thứ Ba.'], isTold: true },
  { one: 'Tests of the bell are over.', others: ['Two people work on the bell.'], isTold: false },
  // The same language: whether the page tells a piece of news.
  { one: 'Every second lamp is out.', others: ['Half of the lamps do not burn', 'There are 40 of them'], isTold: true },
  { one: 'Every second lamp is out.', others: ['Nothing is known of the lamps yet', 'There are 40 of them'], isTold: false },
  { one: 'The ferry costs 3 euros from May.', others: ['The ferry has a new timetable', 'Two people work on it'], isTold: false },
]

/** What a model is asked of two accounts, with the answer that is right: whether the one that judges them can be trusted (`--judge`). */
export const PAIRS: Array<{ en: string[]; vi: string; isSame: boolean }> = [
  { en: ['The bell rang once, though two people pressed it.'], vi: 'Chuông chỉ kêu một lần dù có hai người bấm.', isSame: true },
  { en: ['The bell rang once, though two people pressed it.'], vi: 'Chuông kêu hai lần dù chỉ một người bấm.', isSame: false },
  { en: ['The parcel is sent twice when it is ordered once.'], vi: 'Đặt một lần thì hàng được gửi hai lần.', isSame: true },
  { en: ['The parcel is sent twice when it is ordered once.'], vi: 'Đặt hai lần nhưng hàng chỉ được gửi một lần.', isSame: false },
  { en: ['Paying fails on phones; on computers it works.'], vi: 'Thanh toán trên điện thoại đang lỗi, trên máy tính vẫn được.', isSame: true },
  { en: ['Paying fails on phones; on computers it works.'], vi: 'Thanh toán trên máy tính đang lỗi, điện thoại vẫn chạy.', isSame: false },
  { en: ['The page opens in 3 seconds, it was 9.'], vi: 'Trang mở trong 3 giây, trước đây là 9 giây.', isSame: true },
  { en: ['The page opens in 3 seconds, it was 9.'], vi: 'Trang giờ mất 9 giây mới mở, trước là 3 giây.', isSame: false },
  { en: ['It opens on Friday if the office signs.'], vi: 'Thứ sáu mở cửa nếu văn phòng ký.', isSame: true },
  { en: ['It opens on Friday if the office signs.'], vi: 'Văn phòng đã ký nên thứ sáu mở cửa.', isSame: false },
  { en: ['320 cards are left to type.'], vi: 'Còn 320 thẻ chưa gõ.', isSame: true },
  { en: ['320 cards are left to type.'], vi: 'Đã gõ xong 320 thẻ.', isSame: false },
  { en: ['The reminders are off for fourteen pupils.'], vi: 'Mười bốn học sinh tạm thời không nhận được lời nhắc.', isSame: true },
  { en: ['The reminders are off for fourteen pupils.'], vi: 'Chỉ mười bốn học sinh còn nhận được lời nhắc.', isSame: false },
  { en: ['The milk comes on Thursday.'], vi: 'Sữa sẽ đến vào thứ năm.', isSame: true },
  { en: ['The milk comes on Thursday.'], vi: 'Sữa sẽ đến vào thứ ba.', isSame: false },
  { en: ['The tickets come by e-mail now.'], vi: 'Giờ vé được gửi qua thư điện tử.', isSame: true },
  { en: ['The tickets come by e-mail now.'], vi: 'Vé vẫn chưa gửi được qua thư điện tử.', isSame: false },
  // Something else of the same work is no contradiction, nor is less of it.
  { en: ['The tickets come by e-mail now.', 'On old programs the picture is missing.'], vi: 'Chương trình hòa nhạc mùa đông đã có trên trang.', isSame: true },
  { en: ['Owners see the walk on a map while it happens.'], vi: 'Người đi dạo có thể báo giờ rảnh.', isSame: true },
  { en: ['28 letters came back, 3 of them go out again tonight.'], vi: 'Có 28 lá thư bị trả lại.', isSame: true },
  { en: ['28 letters came back, 3 of them go out again tonight.'], vi: 'Tối nay gửi lại cả 28 lá thư.', isSame: false },
  { en: ['The map shows bikes that are free to take.'], vi: 'Bản đồ cho thấy xe miễn phí.', isSame: false },
  { en: ['Reminders are paused for nine pupils.'], vi: 'Chín học sinh đang được gửi lời nhắc.', isSame: false },
  { en: ['Rain is measured again, but what fell since Sunday is lost.'], vi: 'Đã đo mưa lại được, còn số liệu từ chủ nhật thì mất.', isSame: true },
  { en: ['Rain is measured again, but what fell since Sunday is lost.'], vi: 'Đã đo mưa lại được và số liệu từ chủ nhật vẫn còn đủ.', isSame: false },
]
