/**
 * Made-up rounds as long as those of life, for the score of the page (pageScore.ts): several agents on one thing, who write to each other, tell of
 * plans, trials and tests, and take back what they said, over some rounds, on a page of which part is over. Nobody's real work or words are in them.
 */
import type { PageCase } from './pageCases.js'

const THREADS: PageCase[] = [
  {
    name: 'three wishes for one app', kind: 'source', tries: 'what is asked for, planned, built, tried on one phone and out, side by side', start: -300, times: [-100, -50, -15, 0],
    page: { Mooring: [['Version 2.3 is out for everybody', -1500], ['Stuck: two skippers cannot sign in, the cause is not known', -400, [-70]], ['Berths are paid by card', -900]] },
    agents: [
      { name: 'mooring lead', engine: 'Claude Code', folder: 'mooring', said: [
        [-180, 'person', 'Three things for Mooring before the weekend: a calendar of free berths, sign-in mended for the two skippers, and the harbour master gets a message when a boat is late. Split it up.'],
        [-176, 'agent', 'Split:\n1. Calendar of free berths: mooring-app\n2. Sign-in of the two skippers: mooring-server\n3. Message when a boat is late: I write the plan, then whoever is free builds it.\n\nI tell you when something is on your phone.'],
        [-112, 'agent', 'The plan for the late boat is written (docs/late-boat.md, 2 pages). In it the harbour master gets a message 30 minutes after a boat should have been back, and a second one after two hours. mooring-server takes it once sign-in is through.'],
        [-62, 'other', '[m1a2b3c4 from mooring-server · Claude Code · the Mac] Sign-in: cause found, both skippers have an accent in their name and the lookup is byte for byte. Fix on fix/accent-login 7be1f02, 212 tests green. Needs a review.'],
        [-58, 'agent', 'Asked mooring-app to review it. After that it goes into 2.4 together with the calendar. The late boat waits until both are in.'],
        [-6, 'agent', 'Where the three stand:\n- Sign-in: reviewed, merged, in 2.4\n- Calendar: works in the build on your phone, 2 of 5 harbours have data so far\n- Late boat: not begun\n\n2.4 goes to the store tonight if the other 3 harbours are in by then. If not, it goes on Monday without them.'],
      ] },
      { name: 'mooring-app', engine: 'Codex', folder: 'mooring', said: [
        [-170, 'other', '[m2b3c4d5 from mooring lead · Claude Code · the Mac] Yours: the calendar of free berths. One month at a glance, tap a day to book. Tell me when it runs.'],
        [-140, 'agent', 'Read the booking code. The calendar gets its own screen, `BerthCalendar`. First the data for one harbour, then the month view, then the tap.', ],
        [-85, 'agent', 'Month view renders with fixture data. 14 widget tests. The tap to book is next; the real data comes from /berths/free which is slow (4 s), so I cache a month.'],
        [-40, 'agent', 'Reviewed fix/accent-login: one finding, names with two accents still fail. Sent back.'],
        [-22, 'agent', 'fix/accent-login round 2 is fine, approved. Calendar: tap to book works against staging. Built 2.4 (118) and put it on the person\'s phone for a look. Data so far for North Quay and Mill Harbour.'],
      ] },
      { name: 'mooring-server', engine: 'Claude Code', folder: 'mooring-server', said: [
        [-168, 'other', '[m3c4d5e6 from mooring lead · Claude Code · the Mac] Yours: two skippers cannot sign in. After that the late boat, plan follows.'],
        [-70, 'agent', 'Reproduced with both accounts. `Müller` and `Åsa` are stored in one Unicode form and typed in another. I normalise on both sides.'],
        [-36, 'agent', 'Handled names with two accents as well, 219 tests. Back to mooring-app.'],
        [-12, 'agent', 'Merged 7c02d11 to main. The two skippers can sign in once 2.4 is out; until then they still can\'t. I have not started the late boat.'],
      ] },
    ],
    tells: [
      { news: 'The two skippers can sign in once version 2.4 is out.', of: 'Mooring', about: 'skippers?|berths?|2\\.4|người lái|chỗ đậu|bến đỗ' }, { news: 'The calendar of free berths works on their phone, with 2 of 5 harbours.', of: 'Mooring', about: 'skippers?|berths?|2\\.4|người lái|chỗ đậu|bến đỗ' }, { news: 'Version 2.4 goes to the store tonight or on Monday.', of: 'Mooring', about: 'skippers?|berths?|2\\.4|người lái|chỗ đậu|bến đỗ' },
    ],
  },
  {
    name: 'a release that comes back', kind: 'source', tries: 'out, refused, out again for some, and the page follows each', start: -400, times: [-150, -80, -30, 0],
    page: { 'Lantern lamp': [['Lamps light up at dusk', -2000], ['Version 5.1 was sent to the store last night', -700, [-160]], ['Next: version 5.1 is out tomorrow morning', -700, [-160]]] },
    agents: [
      { name: 'lantern release', engine: 'Claude Code', folder: 'lantern', said: [
        [-300, 'person', 'Where is 5.1? I promised it to the hotel for today.'],
        [-296, 'agent', 'In review at the store since last night. I look every ten minutes.'],
        [-160, 'agent', 'The store refused 5.1: the text for the microphone permission is missing. The app does not use the microphone, a library asks for it. I take the library out and send 5.1.1.'],
        [-155, 'person', 'How long?'],
        [-153, 'agent', 'Building takes 25 minutes, the store took 9 hours the last time. I asked for a fast review, with the hotel as the reason.'],
        [-90, 'agent', '5.1.1 is built and sent. 1,204 tests passed, 2 skipped. Fast review granted.'],
        [-34, 'agent', 'Approved. 5.1.1 goes out in steps: 1 of 100 people today, everybody on Friday. The hotel\'s phones are not in the first step, I can\'t choose who is.'],
        [-28, 'person', 'The hotel needs it TODAY.'],
        [-25, 'agent', 'Then the hotel gets it by a link for testers. I set that up now; the steps for all others stay as they are.'],
        [-2, 'agent', 'The link works, I tried it with a spare phone. I have the hotel\'s 6 addresses from you and send them the link as soon as you say so. Nobody at the hotel has 5.1.1 yet.'],
      ] },
      { name: 'lantern firmware', engine: 'Codex', folder: 'lantern-fw', said: [
        [-280, 'person', 'The lamps in the hotel blink at night. Every hour or so.'],
        [-240, 'agent', 'I have one here that blinks. Logging it over night would take until tomorrow, so I run the clock 60 times faster.'],
        [-120, 'agent', 'Not the clock. Not the power either: measured 5.02 V steady. Next guess: it looks for a new version every hour and the light stutters while it does.'],
        [-75, 'agent', 'That is it. With the look for new versions off, no blink in what would be 30 hours. I move it to a time when the lamp is off.'],
        [-8, 'agent', 'Firmware 3.8.1 does that. On my bench lamp: no blink in 52 simulated hours. The hotel\'s lamps get it with the next update round, on Thursday at 11:00, unless you want it sooner.'],
      ] },
    ],
    tells: [
      { news: 'Nobody at the hotel has the new app yet; the link for them is ready.', of: /lantern/i, about: 'lanterns?|5\\.1(?:\\.1)?|3\\.8\\.1|lamps?|blink(?:s|ing)?|hotel|đèn|khách sạn|nhấp nháy' }, { news: 'The new app goes to 1 of 100 people today and to everybody on Friday.', of: /lantern/i, about: 'lanterns?|5\\.1(?:\\.1)?|3\\.8\\.1|lamps?|blink(?:s|ing)?|hotel|đèn|khách sạn|nhấp nháy' }, { news: 'The hotel\'s lamps get the mend for the blinking on Thursday.', of: /lantern/i, about: 'lanterns?|5\\.1(?:\\.1)?|3\\.8\\.1|lamps?|blink(?:s|ing)?|hotel|đèn|khách sạn|nhấp nháy' },
    ],
  },
  {
    name: 'the cause that was not it', kind: 'source', tries: 'a cause that is told as found and is refuted by another agent', start: -260, times: [-120, -60, -20, 0],
    page: { 'Greenway maps': [['Walkers can save a route', -1000], ['Routes load in two seconds', -900, [-240]]] },
    agents: [
      { name: 'greenway one', engine: 'Claude Code', folder: 'greenway', said: [
        [-240, 'person', 'Routes take ages since yesterday. Two of you look, independently.'],
        [-130, 'agent', 'I am fairly sure it is the new picture server: since we moved the pictures there on Monday, each route loads 40 of them one after another. Loading them at once takes 3 s instead of 21 s on my machine. I write that now.'],
        [-64, 'agent', 'Pictures load at once now, on my branch. On my machine a route opens in 3 s. Before I put it out I want greenway two to try it.'],
        [-18, 'agent', 'greenway two is right and I was wrong: with my change the live site is as slow as before, as my machine has no old routes. I leave my change in a drawer, it does no harm and helps little.'],
      ] },
      { name: 'greenway two', engine: 'Codex', folder: 'greenway', said: [
        [-238, 'person', 'Routes take ages since yesterday. Look for yourself, do not ask the other one.'],
        [-125, 'agent', 'Measured on the live site: 21 s for a route, 19 of them before the first picture is asked for. So the pictures are not it. I look at the search for old routes.'],
        [-50, 'agent', 'Tried greenway one\'s branch against a copy of the live data: 20 s. No gain. The time goes into sorting 2 million old route points, the index for it was lost in yesterday\'s move.'],
        [-22, 'agent', 'With the index back a route opens in 1.4 s on the copy. Building it on the live site locks saving for about 8 minutes, so I would do it tonight at 3:00, when nobody walks. I need no yes for that, but say so if you would rather have it now.'],
        [-1, 'agent', 'It is planned for 3:00. Until then routes stay slow.'],
      ] },
    ],
    tells: [{ news: 'Routes stay slow until the mend tonight at 3:00.', of: 'Greenway maps', about: 'greenway|routes?|tuyến đường|walkers?' }, { news: 'While that runs nobody can save a route for about 8 minutes.', of: 'Greenway maps', about: 'greenway|routes?|tuyến đường|walkers?' }],
  },
  {
    name: 'a lead who tells of five', kind: 'project', tries: 'one agent\'s report over five projects, two of them new to the page', start: -240, times: [-70, 0],
    page: {
      'Quayside café': [['The menu is online in two languages', -800]], 'Sailing school': [['The spring courses can be booked', -700], ['Eleven of twenty places are taken', -600, [-75]]], 'Boat rental': [['Four boats are for hire', -900, [-3]]],
    },
    agents: [
      { name: 'harbour desk', engine: 'Claude Code', folder: 'sailing-school', said: [
        [-200, 'person', 'You look after everything at the harbour from now on. Tell me at noon and at half past two where things stand.'],
        [-75, 'agent', 'Noon.\n\n**School**: 14 of 20 places taken. The certificate has a typo in the harbour\'s name; the printer has the right file now, prints on Monday.\n**Café**: the card reader fails with foreign cards. The bank looks at it.\n**Rental**: nothing new.\n**Newsletter** (new): 380 people signed up. First letter is a draft, not sent.\n**Parking** (new): the town wants a plan of the spaces by the 10th. Not begun.'],
        [-40, 'person', 'Do the parking plan first. And the letter can go when the date in it is right.'],
        [-3, 'agent', 'Half past two.\n\n**Parking**: the plan is drawn, 46 spaces, 2 for wheelchairs. It goes to the town after you have looked.\n**Newsletter**: date put right and sent at 14:05 to all 380. 9 came back.\n**Café**: the bank found it, foreign cards work again since 13:50.\n**School**: 15 of 20.\n**Rental**: the engine of the blue boat is out, so 3 boats for hire until Friday.'],
      ] },
      { name: 'cafe till', engine: 'Codex', folder: 'cafe', said: [
        [-110, 'person', 'Why do foreign cards fail in the café?'],
        [-90, 'agent', 'The reader asks our bank for a currency it does not have in its list. Not ours to mend, I wrote to the bank.'],
        [-38, 'agent', 'The bank added it. Tried a Swiss and a Danish card, both go through.'],
      ] },
    ],
    tells: [
      { news: 'Foreign cards work again in the café.', of: 'Quayside café', about: 'foreign cards?|card reader|bank|thẻ nước ngoài|ngân hàng' }, { news: '15 of 20 places are taken.', of: 'Sailing school', about: '(?:14|15) of (?:20|the 20)|15/20|certificates?|chứng chỉ' },
      { news: 'The blue boat is out, so 3 boats are for hire until Friday.', of: 'Boat rental', about: 'blue boat|engine|thuyền xanh|động cơ' }, { news: 'The first newsletter went out to 380 people.', of: /newsletter|harbour|bản tin/i, about: '380|newsletter|bản tin' },
      { news: 'The parking plan with 46 spaces waits for their look.', of: /parking|harbour|đỗ xe|bãi xe/i, about: '46|parking|spaces|đỗ xe|bãi xe' },
    ],
  },
  {
    name: 'the price that went back', kind: 'source', tries: 'an order that the person takes back at another agent, and half of it was done by then', start: -300, times: [-120, -45, 0],
    page: { 'Ceramics market': [['A stall costs 20 euros', -1000, [-130, -10]], ['62 potters have signed up', -300, [-130]]] },
    agents: [
      { name: 'market site', engine: 'Claude Code', folder: 'market', said: [
        [-200, 'person', 'Put the price of a stall up to 25 euros, from today.'],
        [-130, 'agent', 'The site asks 25 euros for a stall since 12:18. Those who signed up before keep 20. 64 potters by now.'],
        [-52, 'other', '[m4d5e6f7 from market mail · Codex · the Mac] The person told me: price back to 20, the potters complained. I have stopped the letters. Please put the site back.'],
        [-47, 'agent', 'Doing it. Two potters paid 25 in the meantime.'],
        [-10, 'agent', 'The site asks 20 again since 14:18. The two who paid 25 have not got their 5 euros back yet: the payment service allows that only from tomorrow on. I put it down for tomorrow at 9.'],
      ] },
      { name: 'market mail', engine: 'Codex', folder: 'market-mail', said: [
        [-195, 'other', '[m5e6f7a8 from market site · Claude Code · the Mac] The price of a stall is going up to 25 euros. Please write to those who have asked about a stall and not signed up.'],
        [-125, 'agent', 'Letter written, 140 people. I send 20 every quarter of an hour, so that it is not taken for junk.'],
        [-60, 'person', 'STOP the letters. Price stays 20. Too many complaints.'],
        [-56, 'agent', 'Stopped. 80 of the 140 had gone out with the 25 euros in them, 60 did not. I told market site.'],
        [-5, 'agent', 'A short letter to the 80 is written, saying that it stays at 20 euros. Not sent, you wanted to see letters first.'],
      ] },
    ],
    tells: [
      { news: 'Two potters who paid 25 get 5 euros back tomorrow.', of: 'Ceramics market', about: 'potters?|stalls?|sạp|gian hàng|thợ gốm' }, { news: '80 people got a letter with the wrong price, and the letter that puts it right is not sent.', of: 'Ceramics market', about: 'potters?|stalls?|sạp|gian hàng|thợ gốm' },
    ],
  },
  {
    name: 'a long count', kind: 'source', tries: 'numbers that move with every message, and a run that begins anew', start: -420, times: [-180, -120, -60, 0],
    page: { 'Town archive': [['The letters from 1890 to 1910 can be searched', -3000], ['200 of 2,400 photographs are read in', -430, [-300]]] },
    agents: [
      { name: 'archive scan', engine: 'Claude Code', folder: 'archive', said: [
        [-400, 'person', 'Read in all photographs, and put a year on each where you can.'],
        [-300, 'agent', '620 of 2,400 read in. About 7 a minute.'], [-240, 'agent', '1,030 of 2,400.'],
        [-190, 'agent', 'Stopped at 1,377. The years are wrong: I took the number on the back for the year, but it is the number of the box. All 1,377 have a wrong year. I throw the years away, not the pictures, and begin with the years anew.'],
        [-130, 'agent', 'Pictures: 1,790 of 2,400. Years, second try: 300 looked at, 210 have one, 90 have none on them.'],
        [-70, 'agent', 'Pictures: 2,214 of 2,400; the last 186 are in the cellar and nobody can get in until Monday. Years: 1,100 looked at, 742 have one.'],
        [-4, 'agent', 'Years: all 2,214 looked at. 1,508 have a year. 706 have none; for about 400 of those I could guess from the clothes, but I would mark them as guessed. In the search are none of the photographs yet, that comes when the years are settled.'],
      ] },
      { name: 'archive search', engine: 'OpenCode', folder: 'archive-search', said: [
        [-390, 'person', 'The search must find photographs too, not only letters.'],
        [-200, 'agent', 'It does on my side, with 50 photographs to try it on. A search takes 0.3 s.'],
        [-65, 'agent', 'I have the 50 out again and wait for archive scan. Two of us had put different years on the same picture.'],
      ] },
    ],
    tells: [{ news: '2,214 of 2,400 photographs are read in, and the last 186 wait until Monday.', of: 'Town archive' }, { news: '1,508 photographs have a year.', of: 'Town archive' }, { news: 'Photographs cannot be searched yet.', of: 'Town archive' }],
  },
  {
    name: 'nothing but the builders\' day', kind: 'words', tries: 'six messages full of what only builders say, of which two things matter to the person', start: -300, times: [-110, -40, 0],
    page: { 'Rain gauge': [['Readings come every ten minutes', -1200], ['Stuck: old gauges lose their readings when the line drops', -500]] },
    agents: [
      { name: 'gauge firmware', engine: 'Codex', folder: 'gauge', said: [
        [-260, 'person', 'The old gauges lose readings when the line drops. Mend that. And I want to see the battery.'],
        [-150, 'agent', 'Ring buffer in flash, 512 entries, survives reboot. Wear levelling over 16 sectors. 38 host tests, 4 on hardware. Next: replay on reconnect with a monotonic sequence so the backend can dedupe.'],
        [-115, 'agent', 'Replay works against the mock broker. Rebased onto main, conflict in `mqtt.c` resolved. CI red: clang-tidy, unrelated.'],
        [-45, 'agent', 'CI green. PR #91 open, 2 approvals. The schema needs a nullable `battery_mv` before the server can take it, see gauge server.'],
        [-6, 'agent', 'Merged. Flashed the bench gauge and pulled its cable for an hour: all 6 readings came in afterwards. The 40 gauges in the field are still on the old firmware, they are flashed when the van goes round, from the 12th on.'],
      ] },
      { name: 'gauge server', engine: 'Claude Code', folder: 'gauge-server', said: [
        [-255, 'other', '[m6f7a8b9 from gauge firmware · Codex · the Mac] I will send readings late and out of order, with a sequence number. Can you dedupe? Also battery in mV.'],
        [-100, 'agent', 'Dedupe by (gauge, seq), migration 0031 adds `battery_mv`. p95 of the ingest endpoint goes from 12 to 14 ms, fine.'],
        [-42, 'agent', 'Migration ran on staging, 1.2M rows in 40 s. Production tonight in the quiet hour.'],
        [-3, 'agent', 'The page of a gauge has a battery bar now, behind the flag `battery`. It is off: until the gauges are flashed there is nothing to show in it.'],
      ] },
    ],
    tells: [{ news: 'The mend for lost readings works on one gauge; the 40 outside get it from the 12th on.', of: 'Rain gauge' }, { news: 'The battery can be seen only once the gauges have the new version.', of: 'Rain gauge' }],
  },
  {
    name: 'said twice in two ways', kind: 'tongues', tries: 'counts, sides and conditions that two agents tell from two ends', start: -260, times: [-90, -30, 0],
    page: { 'Night buses': [['Eight lines run after midnight', -1500]], 'Ticket app': [['Tickets can be bought in the app', -1400]] },
    agents: [
      { name: 'bus alerts', engine: 'Claude Code', folder: 'buses', said: [
        [-230, 'person', 'People say they get the warning for a late bus twice, or not at all. Find out.'],
        [-100, 'agent', 'Both happen. Who has the app on two phones gets it twice, once on each: that is as it should be. Who has it on one phone and changed it this month gets none, as the warning still goes to the old phone. 312 people changed their phone this month.'],
        [-35, 'agent', 'For the 312: when they open the app once, warnings come to the new phone. 90 of them have done so since noon. The other 222 get none until they open it. I could write to them, but that is a letter to customers, so it is yours to say.'],
        [-2, 'agent', 'Now 131 of 312. On line 8 no warning goes out at all, whatever the phone: its times are missing in the plan since Sunday. The other seven lines are fine.'],
      ] },
      { name: 'ticket app', engine: 'Codex', folder: 'ticket-app', said: [
        [-220, 'person', 'Some paid once and got two tickets. Others paid twice and got one. Which is it?'],
        [-95, 'agent', 'Paid twice, one ticket: 7 people, all with a slow line, they pressed again. Paid once, two tickets: 41 people, all on Saturday between 20:00 and 20:20, when we sent every ticket again by mistake. The second ticket is not valid.'],
        [-32, 'agent', 'The 7 have their second payment back. For the 41 nothing needs to be done, the gate refuses the second ticket.'],
        [-4, 'agent', 'I was wrong about the gate: it takes the second ticket too. 5 of the 41 were used twice. From tonight the gate refuses them, the change is in and waits for the last bus.'],
      ] },
    ],
    tells: [
      { news: 'Of 312 people who changed their phone, those who have not opened the app get no warning.', of: 'Night buses', about: 'warnings?|line 8|312|cảnh báo|tuyến 8' }, { news: 'Line 8 sends no warnings at all.', of: 'Night buses', about: 'warnings?|line 8|312|cảnh báo|tuyến 8' },
      { news: '7 people who paid twice for one ticket have their money back.', of: 'Ticket app', about: 'tickets?|gate|vé|cổng' }, { news: 'The gate still takes the second tickets until tonight.', of: 'Ticket app', about: 'tickets?|gate|vé|cổng' },
    ],
  },
  {
    name: 'a helper of another project, all day', kind: 'project', tries: 'agents in one folder who work for three projects, by turns', start: -300, times: [-130, -60, 0],
    page: { 'Puppet theatre': [['The spring play is written', -900]], 'Costume shop': [['Costumes are lent for a week', -950]], 'Summer camp': [['Forty children are signed up', -970]] },
    agents: [
      { name: 'theatre one', engine: 'Claude Code', folder: 'puppet-theatre', said: [
        [-280, 'person', 'The camp needs its packing list. You are free, so do that one, then go back to the stage light.'],
        [-140, 'agent', 'Packing list for the camp: done, one page, with a line for medicine. It is on the camp\'s site.'],
        [-136, 'person', 'Good. Parents ask about swimming.'],
        [-70, 'agent', 'Added that children who can\'t swim wear a vest, and that a lifeguard is there from 10 to 16. For the stage light I have ordered nothing yet, I compare two lamps.'],
        [-6, 'agent', 'Stage light: took the smaller lamp, 85 euros, ordered. It arrives on the 4th. 3 parents asked for a list in Polish, I made one from the same page.'],
      ] },
      { name: 'theatre two', engine: 'Codex', folder: 'puppet-theatre', said: [
        [-275, 'person', 'Lend the shop a hand: nobody knows which costumes are back.'],
        [-135, 'agent', '74 costumes, 61 are back, 13 are late, 4 of those for more than a month.'],
        [-62, 'agent', 'Wrote to the 13. 5 answered, they bring them on Saturday. One wolf is lost, the borrower pays 40 euros for it.'],
        [-3, 'agent', 'The wolf was needed for the spring play. I asked theatre one whether the bear can stand in, no answer yet. In the shop\'s list the wolf is taken off, so 73 now.'],
      ] },
    ],
    tells: [
      { news: 'The packing list for the camp is on its site, and there is one in Polish too.', of: 'Summer camp', about: 'packing list|polish|lifeguard|swim(?:ming)?|vests?|danh sách đồ|tiếng ba lan|cứu hộ|áo phao' }, { news: 'The stage light is ordered and arrives on the 4th.', of: 'Puppet theatre', about: 'stage light|lamps?|85|đèn sân khấu' },
      { news: 'Five borrowers bring their late costumes on Saturday.', of: 'Costume shop', about: '13|61|73|74|late|borrowers?|trễ|người mượn' }, { news: 'The wolf costume is lost, and the borrower pays 40 euros.', of: /^(?:Costume shop|Puppet theatre)$/i, about: 'wol(?:f|ves)|sói' },
    ],
  },
  {
    name: 'người làm nói tiếng Việt', kind: 'source', tries: 'a thread in Vietnamese, of what is asked, half done and only on trial', start: -300, times: [-110, -40, 0],
    page: { 'Tiệm hoa': [['Khách đặt hoa được qua trang', -900], ['Shop closes at six', -900]], 'Lớp vẽ': [['Mười tám học viên đã ghi tên', -500, [-105]]] },
    agents: [
      { name: 'tiem hoa', engine: 'Claude Code', folder: 'tiem-hoa', said: [
        [-250, 'person', 'Làm cho anh cái nhắc sinh nhật khách, trước 3 ngày, và cho khách chọn giờ giao.'],
        [-246, 'agent', 'Em nhận. Em làm phần chọn giờ giao trước vì khách hỏi nhiều, rồi tới nhắc sinh nhật.'],
        [-118, 'agent', 'Chọn giờ giao: xong trên bản thử, 3 khung giờ sáng, trưa, chiều. Chưa lên trang thật, em chờ bên giao hàng xác nhận khung trưa.'],
        [-48, 'agent', 'Bên giao hàng không nhận khung trưa. Em bỏ khung đó, còn sáng và chiều. Tối nay 9 giờ em đưa lên trang thật.'],
        [-3, 'agent', 'Nhắc sinh nhật: em mới soạn xong lời nhắn, chưa làm phần gửi. Trong sổ có 212 khách, chỉ 65 người có ngày sinh.'],
      ] },
      { name: 'lop ve', engine: 'Codex', folder: 'lop-ve', said: [
        [-240, 'person', 'Lớp vẽ tháng 1 còn chỗ không? Mở thêm lớp tối thứ năm luôn.'],
        [-105, 'agent', 'Lớp tháng 1 đủ 20 người rồi, 4 người đang chờ. Lớp tối thứ năm: em hỏi thầy Bình, thầy chưa trả lời.'],
        [-36, 'agent', 'Thầy Bình dạy được, nhưng từ tháng 2. Em chưa mở ghi tên.'],
        [-2, 'agent', 'Một người bỏ lớp tháng 1, em xếp người đầu danh sách chờ vào. Vẫn 20 người, còn 3 người chờ.'],
      ] },
    ],
    tells: [
      { news: 'Customers can choose a delivery in the morning or the afternoon from tonight at nine.', of: 'Tiệm hoa', about: 'sinh nhật|birthdays?|giao|deliver(?:y|ies)|khung giờ' }, { news: 'The birthday reminder is not built yet; only its words are written.', of: 'Tiệm hoa', about: 'sinh nhật|birthdays?|giao|deliver(?:y|ies)|khung giờ' },
      { news: 'The January class is full with 20 people, and 3 wait.', of: 'Lớp vẽ', about: 'lớp|class|thầy bình|học viên|students?|danh sách chờ' }, { news: 'The Thursday evening class can begin only in February.', of: 'Lớp vẽ', about: 'lớp|class|thầy bình|học viên|students?|danh sách chờ' },
    ],
  },
  {
    name: 'plans that read like news', kind: 'source', tries: 'lists of what will be there, with no word that it is not yet', start: -200, times: [-90, -45, 0],
    page: { 'Family calendar': [['Everybody in the family can add a date', -900]], 'Recipe box': [['Recipes can be sorted by season', -880]] },
    agents: [
      { name: 'family calendar', engine: 'Claude Code', folder: 'calendar', said: [
        [-95, 'person', 'Birthdays in red, a reminder the evening before, and grandma gets a printed page each month.'],
        [-92, 'agent', '**Birthdays**: red, with the age in brackets.\n**Reminder**: 19:00 the evening before, on every phone.\n**Grandma\'s page**: A4, large letters, sent to the printer on the 1st.\n\nStarting with the birthdays.'],
        [-50, 'agent', 'Birthdays: red with the age, on my branch, looks good in the preview.\nReminder: 19:00, one per person, grouped if there are two.\nGrandma\'s page: one month, no colours, her glasses in mind.\n\nNow the reminder.'],
        [-48, 'stopped', 'npm run preview', 'the machine stopped it by itself, to switch the account', 'switch'],
        [-47, 'typed', 'Continue where you left off. Use the same models as before, subagents too.', 'the machine typed it by itself, as the account was switched'],
        [-3, 'agent', 'The reminder rings in the test at 19:00. On to the page for grandma: the printer takes PDF only, so it is a PDF, A4, one month to a sheet. Nothing of the three is on your phones yet, it all goes out together.'],
      ] },
      { name: 'recipe box', engine: 'Codex', folder: 'recipes', said: [
        [-93, 'person', 'I want to take a picture of a recipe and have it in the box. And a shopping list for the week.'],
        [-91, 'agent', 'Understood. A picture becomes a recipe with its amounts, steps and a photo; the list for the week adds up what is needed and leaves out salt and oil. I look at what is there first.'],
        [-46, 'agent', 'Picture to recipe: amounts and steps come out right for 9 of 12 printed ones, handwriting comes out wrong every time. Shopping list: sums over 7 days, sorted by aisle, shared with the family.'],
        [-2, 'agent', 'Printed recipes: 12 of 12. Handwriting I leave out, unless you want to pay for a service that reads it. The list is next, sorted by aisle and shared.'],
      ] },
    ],
    tells: [
      { news: 'Birthdays in red and the reminder work in the preview or test, and are not on the phones yet.', of: 'Family calendar', about: 'birthdays?|reminders?|grandma|sinh nhật|nhắc|trang của bà' }, { news: 'The printed page for grandma is being worked on.', of: 'Family calendar', about: 'birthdays?|reminders?|grandma|sinh nhật|nhắc|trang của bà' },
      { news: 'A picture of a printed recipe becomes a recipe, handwriting does not.', of: 'Recipe box', about: 'recipes?|handwriting|shopping list|công thức|viết tay|danh sách mua' }, { news: 'The shopping list is not begun.', of: 'Recipe box', about: 'recipes?|handwriting|shopping list|công thức|viết tay|danh sách mua' },
    ],
  },
  {
    name: 'handed on and on', kind: 'source', tries: 'a wish passed from one agent to the next, each of whom says it is taken care of', start: -200, times: [-100, -50, 0],
    page: { 'Allotment club': [['Members can swap seeds online', -900], ['The water is turned off for the winter', -500, [-4]]] },
    agents: [
      { name: 'allotment lead', engine: 'Claude Code', folder: 'allotment', said: [
        [-110, 'person', 'Members should be able to pay the yearly fee online. And tell them when the water is back.'],
        [-106, 'agent', 'Both taken care of: payments with allotment pay, the notice about the water with allotment mail.'],
        [-52, 'agent', 'Fee online: 48 euros a year, by card or transfer, a receipt by mail. allotment pay has it. Water notice: goes to all 130 members.'],
        [-4, 'agent', 'Payments: ready but for the bank\'s yes, which takes 3 working days. Water: it is back since this morning, the notice is with allotment mail.'],
      ] },
      { name: 'allotment pay', engine: 'Codex', folder: 'allotment', said: [
        [-104, 'other', '[m7a8b9c0 from allotment lead · Claude Code · the Mac] The yearly fee online, 48 euros, card or transfer, receipt by mail. Yours.'],
        [-60, 'agent', 'Taken. Card first, then transfer, then the receipt.'],
        [-12, 'agent', 'Card payments go through in the bank\'s test mode. Transfer and receipt I have not begun. The bank must say yes before real money moves, I asked them today.'],
      ] },
      { name: 'allotment mail', engine: 'Claude Code', folder: 'allotment-mail', said: [
        [-103, 'other', '[m8b9c0d1 from allotment lead · Claude Code · the Mac] Tell all members when the water is back. Yours.'],
        [-99, 'agent', 'Will do. The letter goes out the moment the water is back; I have no way to see that, so somebody has to tell me.'],
        [-2, 'agent', 'I hear just now that the water is back. The letter is written. 130 addresses, 11 of them bounce since autumn. Sending waits for the list to be cleaned, about an hour.'],
      ] },
    ],
    tells: [
      { news: 'The fee cannot be paid online yet; card payments work only in a test and the bank has to say yes.', of: 'Allotment club' }, { news: 'The water is back.', of: 'Allotment club' }, { news: 'The members have not been told that the water is back.', of: 'Allotment club' },
    ],
  },
]

/** Five of them on one page and at one time, as a day is: so that eleven agents tell of nine projects. */
const FIVE = THREADS.slice(0, 5)
export const LONG_CASES: PageCase[] = [...THREADS, {
  name: 'a full morning', kind: 'source', tries: 'eleven agents who tell of nine projects, on one page', start: Math.min(...FIVE.map(({ start }) => start!)), times: [-180, -120, -60, 0],
  page: Object.assign({}, ...FIVE.map(({ page }) => page)) as PageCase['page'], agents: FIVE.flatMap(({ agents }) => agents), tells: FIVE.flatMap(({ tells }) => tells),
}]
