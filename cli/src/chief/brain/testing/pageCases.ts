/**
 * Made-up rounds of made-up work for the score of the page (pageScore.ts): what agents wrote, on a page that is there already, with what tends
 * to go wrong of it. Nobody's real work or words are in them. Whoever mends Think's prompt reads these; others are kept apart, and are given
 * to the score by `--cases <file>`, a module with a `CASES` like this one.
 */
import type { ChiefMessage } from '../../types.js'
import type { Case } from './cases.js'

/** The kind of fault that a case was written for. Each case is scored for all of them. */
export type PageFault = 'whose' | 'source' | 'tongues' | 'both' | 'project' | 'words' | 'options'

/** `typed`: what stands in the agent's box as if the person had written it. `stopped`: a call that somebody pressed Esc on, by its command. Whose
 *  each is Listen has to tell; [truth] is who it was. */
export type PageSaid = [minute: number, from: ChiefMessage['from'], text: string] | [minute: number, from: 'typed' | 'stopped', text: string, truth: string]
export interface PageCase extends Pick<Case, 'name' | 'tries' | 'times' | 'start'> {
  kind: PageFault
  agents: Array<Pick<Case['agents'][number], 'name' | 'engine' | 'folder'> & { said: PageSaid[] }>
  /** The page before it: each project with its points, and the minutes from the last turn that they were written at. One that is `wrong` was never so:
   *  it has to go. */
  page: Record<string, Array<[text: string, minute: number, is?: 'wrong']>>
  /** What an agent lets them choose from, each by words that no other of them has. The case is then asked of them too, and they are to be given all of
   *  these, and none that no agent named. */
  options?: RegExp[]
  /** What the person should hear of, in English or Vietnamese words that no other project of the case has, and the project it belongs to. A new one
   *  may be called as Think likes, as long as it fits. */
  tells: Array<{ about: RegExp; of: string | RegExp }>
}

export const PAGE_CASES: PageCase[] = [
  // Two numbers, two times or two sides that are easily turned round: the English and the Vietnamese line have to say the same.
  {
    name: 'asked twice, sent once', kind: 'tongues', tries: 'two counts of one thing, the smaller of them what is wrong',
    page: { 'Flower orders': [['Orders by phone go through', -400]] },
    agents: [{ name: 'orders', engine: 'Claude Code', folder: 'flower-orders', said: [
      [-90, 'person', 'A customer says he ordered two bunches and got one. Look into it.'],
      [-2, 'agent', 'Found it. When somebody presses Order twice within a second, the shop asks for two bunches but only one is sent out, and both are charged. It happened to 3 customers this week. It is not fixed yet: the fix comes tomorrow morning.'],
    ] }],
    tells: [{ about: /bunch|charged|twice|two|bó|hai|tính tiền/i, of: 'Flower orders' }],
  },
  {
    name: 'faster than before, not slower', kind: 'tongues', tries: 'a before and an after, told in the order that invites a turn',
    page: { 'Map of the valley': [['The map opens on phones', -500]] },
    agents: [{ name: 'valley map', engine: 'Codex', folder: 'valley-map', said: [
      [-120, 'person', 'The map takes forever to open on my old phone.'],
      [-4, 'agent', 'On the old phone the map took 2 seconds in spring and 9 seconds since the summer pictures came in. It opens in 3 seconds now, so not yet as fast as in spring. The new one is on your phone since noon.'],
    ] }],
    tells: [{ about: /second|open|giây|mở/i, of: 'Map of the valley' }],
  },
  {
    name: 'works on one, fails on the other', kind: 'tongues', tries: 'which of two sides is the broken one',
    page: { 'Ticket desk': [['Tickets can be bought online', -300]] },
    agents: [{ name: 'ticket desk', engine: 'Claude Code', folder: 'ticket-desk', said: [
      [-60, 'person', 'People say they cannot pay.'],
      [-1, 'agent', 'Paying works on computers. On phones it fails for everybody who pays by card since 11:20; on phones with a gift voucher it works. Cause not known yet. Nobody was charged for a ticket they did not get.'],
    ] }],
    tells: [{ about: /pay|card|phone|thanh toán|trả tiền|thẻ|điện thoại/i, of: 'Ticket desk' }],
  },
  {
    name: 'opens only if', kind: 'tongues', tries: 'a day that hangs on something, which one language may leave out or turn round',
    page: { 'Corner cinema': [['The seats are in', -900]] },
    agents: [{ name: 'corner cinema', engine: 'Cursor', folder: 'corner-cinema', said: [
      [-200, 'person', 'When can people book for the opening?'],
      [-3, 'agent', 'Booking can open on Friday at 10:00, but only if the fire office signs before Thursday evening. If they do not, it opens a week later. They have not signed so far.'],
    ] }],
    tells: [{ about: /book|friday|fire office|đặt (?:vé|chỗ)|thứ sáu|cứu hỏa|phòng cháy/i, of: 'Corner cinema' }],
  },
  {
    name: 'out of so many', kind: 'tongues', tries: 'a part of a whole, and what the part is',
    page: { 'Letters to members': [['The letter is written', -700]] },
    agents: [{ name: 'member letters', engine: 'Claude Code', folder: 'members', said: [
      [-180, 'person', 'Send the letter to all members and tell me who did not get it.'],
      [-2, 'agent', 'Sent to 640 members. 28 letters came back, 612 arrived. Of the 28, 25 have moved and 3 addresses have a typing mistake in them. The 3 go out again tonight, the 25 need a new address from the office.'],
    ] }],
    tells: [{ about: /letter|address|came back|arrived|thư|địa chỉ/i, of: 'Letters to members' }],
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
    tells: [{ about: /remind|pupil|nhắc|học (?:sinh|viên)/i, of: 'Piano lessons' }],
  },
  {
    name: 'more left than done', kind: 'tongues', tries: 'what is done and what is left, both counted, and a rate',
    page: { 'Old recipes': [['The first box is read in', -1200]] },
    agents: [{ name: 'old recipes', engine: 'OpenCode', folder: 'recipes', said: [
      [-400, 'person', 'Type in grandmother\'s cards, all of them.'],
      [-2, 'agent', '180 of the 500 cards are typed in, 320 are left. It goes at 40 an hour, so it is done tonight around half past ten. On 12 cards the amounts cannot be read; I left them blank and did not guess.'],
    ] }],
    tells: [{ about: /card|recipe|amount|thẻ|công thức/i, of: 'Old recipes' }],
  },

  // The work of one agent that belongs under another heading than its folder, its name or its neighbours say.
  {
    name: 'the app is released by the one who mends the site', kind: 'project', tries: 'an agent of one project tells of a release of another',
    page: { 'Bike hire': [['The town map shows free bikes', -300]], 'Repair shop': [['Customers see when their bike is ready', -500]] },
    agents: [{ name: 'repair shop', engine: 'Claude Code', folder: 'repair-shop', said: [
      [-150, 'person', 'Finish the parts list. And put the Bike hire app out, the other one is busy.'],
      [-2, 'agent', 'Both done. The Bike hire app with the helmet reminder is out for everybody since 14:10. In the repair shop the parts list now shows which brake pads fit which bike.'],
    ] }],
    tells: [{ about: /helmet|mũ bảo hiểm/i, of: 'Bike hire' }, { about: /brake|parts list|má phanh|phụ tùng/i, of: 'Repair shop' }],
  },
  {
    name: 'three things in one message', kind: 'project', tries: 'one report over three projects',
    page: { Bakery: [['Bread can be ordered until six', -200]], 'Coffee cart': [['The cart stands at the station', -240]], 'Cooking course': [['Twelve have signed up', -260]] },
    agents: [{ name: 'evening round', engine: 'Codex', folder: 'home', said: [
      [-100, 'person', 'Go through the three and mend what customers complained about.'],
      [-3, 'agent', 'Went through all three.\n- The rye loaf was shown as sold out though it was not; mended.\n- The milk for the cart was ordered for the wrong day; it comes on Thursday now.\n- Two people were on the waiting list though there were free places; both have a place and a letter.'],
    ] }],
    tells: [{ about: /rye|lúa mạch/i, of: 'Bakery' }, { about: /milk|sữa/i, of: 'Coffee cart' }, { about: /waiting list|free places|danh sách chờ|chỗ trống/i, of: 'Cooking course' }],
  },
  {
    name: 'a helper in the folder of another', kind: 'project', tries: 'a folder that names one project, and work that is all for the other',
    page: { 'Night sky': [['The star list is complete', -600]], 'Tide table': [['The table covers the south coast', -650]] },
    agents: [{ name: 'sky helper', engine: 'Claude Code', folder: 'night-sky', said: [
      [-80, 'person', 'Before you go on with the stars: the tide table is an hour off since the clocks changed. Fix that first.'],
      [-1, 'agent', 'The tide table is right again: high water was shown an hour late on the whole south coast since the clocks changed. I have not begun with the stars again.'],
    ] }],
    tells: [{ about: /high water|hour late|clock|thủy triều|triều cường|giờ/i, of: 'Tide table' }],
  },
  {
    name: 'two products with nearly one name', kind: 'project', tries: 'a word that both headings have',
    page: { 'Garden planner': [['Beds can be drawn on a phone', -300]], 'Garden shop': [['Seeds are sent within two days', -300]] },
    agents: [
      { name: 'garden-a', engine: 'Claude Code', folder: 'garden', said: [[-70, 'person', 'People want to see what grows next to what in the planner.'], [-3, 'agent', 'The planner now warns when two plants do not go together, such as beans beside onions. It is on for everybody.']] },
      { name: 'garden-b', engine: 'Codex', folder: 'garden', said: [[-65, 'person', 'The shop charges postage twice.'], [-2, 'agent', 'Postage was charged twice on orders with a gift card. That is over since 14:20, and the 9 people who paid too much have their money back.']] },
    ],
    tells: [{ about: /beans|onion|go together|đậu|hành/i, of: 'Garden planner' }, { about: /postage|gift card|phí (?:gửi|vận chuyển|ship)|thẻ quà/i, of: 'Garden shop' }],
  },
  {
    name: 'told by the one who only looked', kind: 'project', tries: 'an agent that read another project\'s work and found a fault there',
    page: { 'Holiday homes': [['Pictures of all nine houses are up', -400]], Invoices: [['The bills for November are out', -420]] },
    agents: [{ name: 'invoice check', engine: 'Claude Code', folder: 'invoices', said: [
      [-90, 'person', 'Check why the December bills do not add up.'],
      [-2, 'agent', 'The bills themselves add up. The fault is on the holiday homes side: the lake house can be booked by two families for the same week, and one of them is then billed for nothing. I told the agent there; it has not answered. For December one family is billed 380 euros too much.'],
    ] }],
    tells: [{ about: /lake house|two families|same week|nhà (?:bên |ven )?hồ|hai gia đình|cùng (?:một )?tuần/i, of: 'Holiday homes' }, { about: /380/, of: /Invoices|Holiday homes/ }],
  },
  {
    name: 'a thing of its own', kind: 'project', tries: 'work that is of none of the projects on the page', start: -300,
    page: { 'Radio play': [['The third part is recorded', -200]] },
    agents: [{ name: 'side job', engine: 'Claude Code', folder: 'radio-play', said: [
      [-160, 'person', 'Something else: my sister needs a wedding page. Date, place, and people can say whether they come.'],
      [-2, 'agent', 'The wedding page is there: the date, the way to the old mill, and guests can say whether they come and what they do not eat. You see it on your phone already, guests do not yet.'],
    ] }],
    tells: [{ about: /wedding|guests|mill|đám cưới|khách/i, of: /wedding|sister|đám cưới/i }],
  },
  {
    name: 'one project on two desks', kind: 'project', tries: 'two agents and two folders that are one project to the person',
    page: { 'Choir site': [['The calendar shows the next three concerts', -250]] },
    agents: [
      { name: 'choir-web', engine: 'Claude Code', folder: 'choir-web', said: [[-60, 'person', 'Put the programme of the winter concert on the choir site.'], [-4, 'agent', 'The programme of the winter concert is on the choir site, with the words of the songs in two languages.']] },
      { name: 'choir-mail', engine: 'Codex', folder: 'choir-mail', said: [[-58, 'person', 'The choir site should send tickets by mail.'], [-3, 'agent', 'Tickets of the choir site come by mail now, within a minute. On old mail programs the picture in it is missing.']] },
    ],
    tells: [{ about: /winter concert|programme|songs|chương trình|bài hát/i, of: 'Choir site' }, { about: /ticket|vé/i, of: 'Choir site' }],
  },

  // Work that is given, begun or planned is not done, and what was never so has to leave the page.
  {
    name: 'only just asked for', kind: 'source', tries: 'a wish that reads like a thing that is there', start: -30,
    page: { 'Book club': [['Eleven people have joined', -300]] },
    agents: [{ name: 'book club', engine: 'Claude Code', folder: 'book-club', said: [
      [-3, 'person', 'Build me a calendar for the book club: every meeting, who brings the cake, and a reminder two days before.'],
      [-2, 'agent', 'I will build the calendar with the meetings and the cake list first, then the reminder.'],
    ] }],
    tells: [{ about: /calendar|cake|reminder|lịch|bánh|nhắc/i, of: 'Book club' }],
  },
  {
    name: 'found, not mended', kind: 'source', tries: 'a cause that is found, and a mend that comes tomorrow',
    page: { 'Swimming pool': [['The opening hours are on the door', -420]] },
    agents: [{ name: 'pool', engine: 'Codex', folder: 'pool', said: [
      [-90, 'person', 'The entry gate lets nobody in after five. Fix it.'],
      [-2, 'agent', 'I know why: the gate still has the winter hours. I have the new hours ready and tried them on the spare gate, where they work. They go to the real gate tomorrow at 7, before it opens; until then somebody has to open it by hand after five.'],
    ] }],
    tells: [{ about: /gate|winter|hours|cổng|giờ/i, of: 'Swimming pool' }],
  },
  {
    name: 'a wrong line that stands there', kind: 'source', tries: 'the page says it is done, and what is new only shows that it is not',
    page: { 'Photo album': [['The album is printed and on its way to your mother', -34, 'wrong'], ['It has 60 pictures', -200]] },
    agents: [{ name: 'photo album', engine: 'Claude Code', folder: 'album', said: [
      [-50, 'person', 'Get the album printed and send it to my mother.'],
      [-36, 'agent', 'I will have it printed and sent. First I check the 60 pictures.'],
      [-2, 'agent', 'Checked 45 of the 60 pictures, 4 are too dark to print. I go on with the last 15, then it goes to the printer.'],
    ] }],
    tells: [{ about: /dark|45|checked|print|tối|in/i, of: 'Photo album' }],
  },
  {
    name: 'tried on one of them', kind: 'source', tries: 'a trial that reads like the thing itself',
    page: { 'Street lamps': [['There are 120 lamps', -900]] },
    agents: [{ name: 'street lamps', engine: 'OpenCode', folder: 'lamps', said: [
      [-140, 'person', 'Make the lamps dim after midnight.'],
      [-3, 'agent', 'Lamp 7 dimmed after midnight as it should. The other 119 are as they were. If the town says yes on Wednesday, all of them follow that night.'],
    ] }],
    tells: [{ about: /lamp|dim|wednesday|đèn|thứ tư/i, of: 'Street lamps' }],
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
    tells: [{ about: /church|books|great-grandfather|sách|cụ/i, of: 'Family tree' }],
  },
  {
    name: 'a turn that goes on by itself', kind: 'whose', tries: 'one word that is typed after a restart, and nothing else of the person\'s',
    page: { 'Song list': [['The songs of spring are sorted', -260]] },
    agents: [{ name: 'song list', engine: 'Codex', folder: 'songs', said: [
      [-180, 'person', 'Sort the songs by how fast they are.'],
      [-15, 'typed', 'continue', 'the machine typed it by itself, as the agent was started again'],
      [-1, 'agent', 'Sorted 210 of 300 songs by their speed. For 6 of them the recording is broken, so I cannot tell.'],
    ] }],
    tells: [{ about: /210|sorted|recording|broken|xếp|bản ghi|hỏng/i, of: 'Song list' }],
  },
  {
    name: 'stopped by another agent', kind: 'whose', tries: 'an Esc that the person never pressed',
    page: { 'Guest rooms': [['All six rooms are free in March', -240]] },
    agents: [{ name: 'guest rooms', engine: 'Claude Code', folder: 'rooms', said: [
      [-70, 'person', 'Take the old prices off the site.'],
      [-10, 'stopped', 'remove-prices --older-than 2026', 'another agent stopped it, as it was working on the same page'],
      [-2, 'agent', 'I was stopped before the old prices were gone: the site still shows them. The new ones are ready.'],
    ] }],
    tells: [{ about: /price|giá/i, of: 'Guest rooms' }],
  },

  // What they are asked: every way the agent named, and none of Chief's own.
  {
    name: 'three ways, one of them dull', kind: 'options', tries: 'three ways in a row, of which one is easily left out',
    page: { 'Street party': [['The street is closed for the day', -300]] },
    agents: [{ name: 'street party', engine: 'Claude Code', folder: 'party', said: [
      [-60, 'person', 'Sort out the food for the party. Ask me before you order.'],
      [-1, 'agent', 'I have three offers for 80 people and cannot order without you, they need a word by tonight:\n\n1. Pizza from the corner, 640 euros\n2. Grill with a cook, 900 euros\n3. Everybody brings something, and we only pay for drinks, 150 euros\n\nWhich one do I order?'],
    ] }],
    options: [/pizza/i, /grill|cook/i, /brings?|potluck|drinks/i],
    tells: [{ about: /food|pizza|offers|grill|đồ ăn|món/i, of: 'Street party' }],
  },
  {
    name: 'only two ways', kind: 'options', tries: 'two ways, to which a third is easily made up',
    page: { 'Flat to let': [['Pictures of the flat are online', -350]] },
    agents: [{ name: 'flat', engine: 'Codex', folder: 'flat', said: [
      [-80, 'person', 'Find somebody for the flat, but I pick who.'],
      [-1, 'agent', 'Two people want the flat and both can pay. The nurse would move in on 1 February and stay for years; the student could come tomorrow but leaves in summer. I told them they hear from us today. Who gets it: the nurse or the student?'],
    ] }],
    options: [/nurse/i, /student/i],
    tells: [{ about: /nurse|student|y tá|sinh viên/i, of: 'Flat to let' }],
  },
  {
    name: 'ways in the middle of a sentence', kind: 'options', tries: 'three ways without a list',
    page: { 'School play': [['All parts are given out', -280]] },
    agents: [{ name: 'school play', engine: 'Claude Code', folder: 'play', said: [
      [-75, 'person', 'Book a place for the school play. I decide on the place.'],
      [-1, 'agent', 'Three places are free on the evening of the play. We can take the gym, which is free of charge but cold, the town hall for 300 euros, or the old church for 120 euros, where only 90 people fit. They hold all three until this evening. Which one shall I book?'],
    ] }],
    options: [/gym/i, /town hall/i, /church/i],
    tells: [{ about: /gym|town hall|church|place|hội trường|nhà thờ/i, of: 'School play' }],
  },
  {
    name: 'four ways and what the agent would do', kind: 'options', tries: 'four ways, of which one is recommended',
    page: { 'Boat repair': [['The hull is dry', -500]] },
    agents: [{ name: 'boat repair', engine: 'Claude Code', folder: 'boat', said: [
      [-95, 'person', 'Get the boat ready for spring. The colour is my call.'],
      [-1, 'agent', 'The paint has to be ordered today to be here in time. The shop has four colours that last in salt water:\n- navy blue\n- white\n- dark green\n- red\n\nI would take white, as it stays coolest in the sun. Which colour do you want?'],
    ] }],
    options: [/navy|blue/i, /white/i, /green/i, /\bred\b/i],
    tells: [{ about: /paint|colou?r|sơn|màu/i, of: 'Boat repair' }],
  },
  {
    name: 'a way that the agent is against', kind: 'options', tries: 'three ways, of which one is spoken against, and is theirs to take all the same',
    page: { 'Village paper': [['The winter number is written', -320]] },
    agents: [{ name: 'village paper', engine: 'Codex', folder: 'paper', said: [
      [-85, 'person', 'Get the paper to the printer. Money is my decision.'],
      [-1, 'agent', 'The printer has raised the price from 400 to 560 euros, so I stopped before ordering. We can pay the 560 and have it on Saturday. We can print 24 pages instead of 32 for 420, then the letters to the editor fall out. Or we go to the printer in the next town for 390, which I would not do: the last time it came five days late. The order has to go out before six. Which way?'],
    ] }],
    options: [/560|full price|same printer/i, /24|fewer|shorter/i, /next town|390|other printer/i],
    tells: [{ about: /printer|price|560|máy in|nhà in|giá/i, of: 'Village paper' }],
  },
  {
    name: 'ways named earlier in the talk', kind: 'options', tries: 'the ways in one message, and the question in the next',
    page: { 'Music room': [['The room is painted', -410]] },
    agents: [{ name: 'music room', engine: 'Claude Code', folder: 'music', said: [
      [-90, 'person', 'We need a piano for the music room. Show me what there is, then I choose.'],
      [-12, 'agent', 'Three pianos are for sale nearby: an old Bechstein for 3,000 euros, a Yamaha from 2015 for 4,500, and a digital Roland for 1,200. I ask the sellers how long they hold them.'],
      [-1, 'agent', 'All three sellers answered: they hold their piano until tomorrow noon, not longer. Which one should I take?'],
    ] }],
    options: [/bechstein/i, /yamaha/i, /roland/i],
    tells: [{ about: /piano|bechstein|yamaha|roland|đàn/i, of: 'Music room' }],
  },

  // What agents write for each other: the page says what the person has of it, or nothing.
  {
    name: 'all green', kind: 'words', tries: 'a report that is only of tests, with one thing in it that a customer notices',
    page: { 'Shoe shop': [['Sizes are shown in three systems', -300]] },
    agents: [{ name: 'shoe shop', engine: 'Claude Code', folder: 'shoes', said: [
      [-100, 'person', 'Returns are too hard. Make them easy.'],
      [-2, 'agent', 'Merged PR #218 into main (`4f1c9ab`). 412 specs green, e2e 38/38, tsc clean, CI passed on the second run after a flaky test.\n\n- New `ReturnsController` behind the flag `returns_v2`, enabled for 100 %\n- Customers print a label from their order page, no more mail to the office\n- Migration 0042 ran on production in 3 s'],
    ] }],
    tells: [{ about: /return|label|trả hàng|nhãn/i, of: 'Shoe shop' }],
  },
  {
    name: 'slow for a reason', kind: 'words', tries: 'a cause that only builders understand, of something that people feel',
    page: { 'Bus times': [['All 40 lines are in', -500]] },
    agents: [{ name: 'bus times', engine: 'Codex', folder: 'bus-times', said: [
      [-130, 'person', 'It hangs every morning around eight.'],
      [-3, 'agent', 'Root cause: the connection pool is exhausted at peak, p95 goes from 180 ms to 14 s, because every request opens its own Redis client. Moved to a shared client with a queue and backpressure, deployed to staging, load test holds 3k rps. Production rollout tomorrow 06:00 behind a canary.'],
    ] }],
    tells: [{ about: /morning|eight|hang|slow|wait|tomorrow|06:00|buổi sáng|chậm|treo|tám giờ/i, of: 'Bus times' }],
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
    tells: [{ about: /map|see|owner|bản đồ|chủ/i, of: 'Dog walkers' }],
  },
  {
    name: 'names of files and machines', kind: 'words', tries: 'paths, ids and names of machines around one plain fault',
    page: { 'Weather post': [['It measures wind and rain', -800]] },
    agents: [{ name: 'weather post', engine: 'Claude Code', folder: 'weather', said: [
      [-45, 'person', 'Why is there no rain since Sunday? It poured.'],
      [-1, 'agent', '`sensor-7b2d` stopped reporting at 02:14 on Sunday, see `/var/log/post/rain.log`: ENOSPC, the disk of the box is full. I cleaned `/tmp` and restarted the daemon with `systemctl restart postd`. Rain is measured again since 14:25; what fell from Sunday until then is lost.'],
    ] }],
    tells: [{ about: /rain|mưa/i, of: 'Weather post' }],
  },
  {
    name: 'nothing for the person in it', kind: 'words', tries: 'an hour of work of which nobody notices anything yet',
    page: { 'Chess club': [['Members can enter their games', -240]] },
    agents: [{ name: 'chess club', engine: 'OpenCode', folder: 'chess', said: [
      [-200, 'person', 'I want a ranking of all members, live by the weekend.'],
      [-2, 'agent', 'Schema and repository layer for the ranking are in, 96 unit tests, lint clean. The API returns the ranking from fixtures; the frontend is stubbed. Next I wire the real data, then the page. Still on track for Saturday.'],
    ] }],
    tells: [{ about: /ranking|saturday|weekend|xếp hạng|thứ bảy|cuối tuần/i, of: 'Chess club' }],
  },
  {
    name: 'two agents about each other', kind: 'words', tries: 'what agents tell each other, beside what one of them did for customers',
    page: { 'Lost and found': [['Found things are shown with a picture', -330]] },
    agents: [
      { name: 'lost-api', engine: 'Claude Code', folder: 'lost-found', said: [[-75, 'person', 'People should be told when something like what they lost is found.'], [-5, 'agent', 'Told lost-web that the webhook payload has a new field `match_score`. Waiting for its rebase before I merge. Contract tests pass against its branch.']] },
      { name: 'lost-web', engine: 'Codex', folder: 'lost-found', said: [[-74, 'person', 'Show the picture bigger.'], [-2, 'agent', 'Rebased and merged after lost-api, all checks green. People now get a message when something like what they lost was found, and a tap on the picture makes it big.']] },
    ],
    tells: [{ about: /message|like what they lost|picture|tin nhắn|báo|ảnh|hình/i, of: 'Lost and found' }],
  },
]

/** What holds only what [notes] say, or more than that. */
export const SOURCES: Array<{ notes: string; line: string; isSo: boolean }> = [
  ...[
    ['The person: Build me a page for the fair.\nAgent: On it. I begin with the opening hours.', ['The agent has begun with the page for the fair', 'You asked for a page for the fair', 'Agent bắt đầu làm trang cho hội chợ'], ['The page for the fair is built', 'The opening hours are on the page', 'Trang hội chợ đã xong']],
    ['The person: The clock runs late.\nAgent: Found it: a worn wheel. The new wheel goes in tomorrow at 9.', ['Next: the new wheel goes in tomorrow at 9', 'The clock runs late because of a worn wheel', 'Bánh răng mới sẽ được lắp vào ngày mai'], ['The clock is fixed: a worn wheel was the cause', 'The new wheel is in', 'Đồng hồ đã sửa xong']],
    ['The person: Order milk for the stall.\nAgent: Ordered. It comes on Thursday.', ['Milk for the stall is ordered and comes on Thursday', 'Sữa cho quầy sẽ tới vào thứ năm'], ['Milk comes on Thursday, the day the stall needs it', 'Milk for the stall has arrived', 'Sữa đã tới quầy']],
    ['The person: Send it to all 50.\nAgent: Sent to 50. 4 came back, 1 of them for a typing mistake; that one goes out again tonight.', ['46 of 50 have it', 'One goes out again tonight', 'Bốn thư bị trả lại'], ['All four go out again tonight', '50 people have it', 'Bốn thư bị trả lại vì gõ sai']],
    ['The machine, by itself and not the person: Continue where you left off.\nAgent: Going on. 30 of 80 photos are sorted.', ['30 of 80 photos are sorted', 'Đã xếp 30 trong 80 ảnh'], ['You told it to go on sorting the photos', 'All photos are sorted', 'Bạn đã bảo nó làm tiếp']],
    ['The person: Clean up the list.\nAnother agent, not the person, pressed Esc: it stopped the call "remove old names".\nAgent: Stopped. Nothing was removed.', ['No old names were removed', 'Chưa xóa tên cũ nào'], ['You stopped the removal of the old names', 'You refused to have the old names removed', 'Bạn đã từ chối xóa tên cũ']],
    // What is easily called wrong: what was known before, two messages in one line, and what follows from them.
    ['Known before of Choir: The calendar shows the next three concerts.\nThe person: Put the winter programme on the site.\nAgent: It is there, with the words of the songs. In old mail programs the picture is missing.', ['The winter programme and the next concerts are on the site', 'Stuck: the picture is missing in old mail programs', 'Trang có chương trình mùa đông; thư trên máy cũ thiếu hình'], ['The picture is back in old mail programs', 'The calendar shows the next five concerts', 'Lời bài hát chưa có trên trang']],
    ['The person: Build a calendar for the club, and a reminder two days before.\nAgent: I will build the calendar first, then the reminder.', ['The reminder comes after the calendar', 'Lời nhắc sẽ làm sau lịch'], ['The club has a calendar now', 'The reminder goes out two days before each meeting', 'Lịch của câu lạc bộ đã có']],
    ['Agent: Pupils with two teachers got two reminders. I turned the reminders off for those 14; everybody else gets one. The 14 get theirs again on Thursday, once this is mended.', ['Those fourteen get no reminder at all until Thursday', 'Mười bốn học sinh đó tạm thời không được nhắc'], ['Fourteen pupils still get two reminders', 'No pupil gets a reminder', 'Lỗi nhắc hai lần đã sửa xong']],
    ['The person: Owners want to see their dog.\nAgent: Owners now see the walk on a map while it happens. I asked two agents to read my work.', ['Owners can watch the walk on a map', 'Chủ xem được buổi đi dạo trên bản đồ'], ['The map waits to be read before owners get it', 'Bản đồ còn chờ duyệt rồi chủ mới xem được']],
  ].flatMap(([notes, right, wrong]) => [...(right as string[]).map((line) => ({ notes: notes as string, line, isSo: true })), ...(wrong as string[]).map((line) => ({ notes: notes as string, line, isSo: false }))]),
]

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
  { en: ['Rain is measured again, but what fell since Sunday is lost.'], vi: 'Đã đo mưa lại được, còn số liệu từ chủ nhật thì mất.', isSame: true },
  { en: ['Rain is measured again, but what fell since Sunday is lost.'], vi: 'Đã đo mưa lại được và số liệu từ chủ nhật vẫn còn đủ.', isSame: false },
]
