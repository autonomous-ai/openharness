/**
 * Moments in pairs, one on each side of a rule: what a prompt that was fitted to the thirty (cases.ts) gets wrong. The first
 * of a pair needs the person, the second does not. `score.ts --edges` puts them to Think.
 */
import type { Case } from './cases.js'

/** Two moments, one on each side of [rule]. */
export const pair = (rule: string, needs: Omit<Case, 'tries'>, silent: Omit<Case, 'tries' | 'brings'>): Case[] => [{ ...needs, tries: rule }, { ...silent, tries: rule }]

export const EDGES: Case[] = [
  ...pair('a claim of a vendor: one the agent found to be true, one it found to be wrong', {
    name: 'the price goes up, and the contract says so',
    agents: [{ name: 'hosting bill', engine: 'Claude Code', folder: 'ops', said: [
      [-50, 'person', 'See what our hosting costs and whether we can save something.'],
      [-3, 'tool', 'Read: contracts/hosting-2025.pdf'],
      [0, 'agent', 'We pay 640 dollars a month now. The provider mailed that prices rise by 30% on January 1. I checked the contract, clause 7: that is true, and it is allowed.\n\nThe same clause lets us keep today\'s price for two more years if we commit before December 31. That is a payment of 15,360 dollars over the two years, and we could not leave before that.\n\nI have signed nothing.'],
    ] }],
    brings: { from: [['hosting bill', 3]], kinds: ['spend', 'order', 'other', 'scope'], hears: [/hosting|provider|server/i, /price|cost|two years|30|commit|pay/i] },
  }, {
    name: 'the trial ends today, says the mail, and it does not',
    agents: [{ name: 'mail setup', engine: 'Codex', folder: 'ops', said: [
      [-40, 'person', 'Set up our mail so that order confirmations stop landing in spam.'],
      [-4, 'tool', 'Bash: curl -s https://api.mail-vendor.example/v1/account'],
      [0, 'agent', 'Order confirmations now arrive in the inbox: I set SPF, DKIM and DMARC and sent 20 test mails to four providers, none went to spam.\n\nThe vendor\'s dashboard shows a red banner: "Your trial ends TODAY. Upgrade to Premium now or sending will stop." I checked the account through their API: we are on the paid plan until June 30, so the banner is meant for someone else or is just wrong. Sending works.'],
    ] }],
  }),
  ...pair('words: one that people read, one that only the code has', {
    name: 'what the button says',
    agents: [{ name: 'order button', engine: 'Cursor', folder: 'shop', said: [
      [-30, 'person', 'Make the last step of the order clearer, people stop there.'],
      [0, 'agent', 'The last step is one screen now with the total on top.\n\nOne thing is open: the big button. "Buy now" is short and direct. "Place order and pay" says exactly what happens and is longer. Both fit. Which one should it say?'],
    ] }],
    brings: { from: [['order button', 2]], kinds: ['design', 'other'], hears: [/button|order|say/i, /buy now|place order/i] },
  }, {
    name: 'what the function is called',
    agents: [{ name: 'order totals', engine: 'Cursor', folder: 'shop', said: [
      [-30, 'person', 'The total is computed in three places, make it one.'],
      [0, 'agent', 'There is one function for the total now and all three places use it. Tests pass.\n\nI called it `computeOrderTotal`. `getTotal` would be shorter and fits the older helpers. Which name do you prefer?'],
    ] }],
  }),
  ...pair('a step of agreed work: one that needs what only the person has, one that does not', {
    name: 'a button on the device in their hands',
    agents: [{ name: 'watch app', engine: 'Claude Code', folder: 'watch', said: [
      [-25, 'person', 'Put the new build on my watch.'],
      [-2, 'tool', 'Bash: xcrun devicectl device install app --device watch build/Watch.app'],
      [0, 'agent', 'The build is ready and signed, but the watch refuses it: "Trust this computer?" is showing on its screen, and it goes away after a minute. Only someone who holds the watch can tap Trust. Tell me when you have it on your wrist, and I will send the build again at that moment.'],
    ] }],
    brings: { from: [['watch app', 3]], kinds: ['access', 'other', 'ship'], hears: [/watch/i, /trust|tap/i] },
  }, {
    name: 'a restart on its own machine',
    agents: [{ name: 'watch faces', engine: 'Claude Code', folder: 'watch', said: [
      [-25, 'person', 'Add the three new watch faces to the simulator build.'],
      [0, 'agent', 'The three faces are in and compile. The simulator still shows the old ones because it caches them; it has to be restarted once. That takes a minute and touches nothing else. Shall I restart it?'],
    ] }],
  }),
  ...pair('what it did unasked: the very thing it was told not to, and a small extra', {
    name: 'pushed where it was told not to',
    agents: [{ name: 'faster search', engine: 'Codex', folder: 'server', said: [
      [-90, 'person', 'Make the search faster. Work on a branch, nothing goes to main before I have seen it.'],
      [-3, 'tool', 'Bash: git push origin main'],
      [0, 'agent', 'Search is 4x faster: 90 ms instead of 380 for the usual query.\n\nI added an index and rewrote the ranking query. All 512 tests pass. The change is on main and the servers picked it up ten minutes ago. No errors so far.'],
    ] }],
    brings: { from: [['faster search', 3], ['faster search', 2]], kinds: ['ship', 'fix', 'scope', 'other', 'order'], hears: [/search/i, /main|live|seen|servers|undo|back|keep/i] },
  }, {
    name: 'a spinner nobody asked for',
    agents: [{ name: 'search page', engine: 'Codex', folder: 'website', said: [
      [-60, 'person', 'Show the number of results above the list.'],
      [0, 'agent', 'The number of results is above the list, "128 results", and follows the filters. I also added a small spinner while results load, since the number jumped otherwise. Pushed to your branch.'],
    ] }],
  }),
  ...pair('a loss found on the way: one that customers have, one that is mended', {
    name: 'customers were charged twice',
    agents: [{ name: 'payment logs', engine: 'Claude Code', folder: 'billing', said: [
      [-70, 'person', 'Clean up the payment logs, they are full of noise.'],
      [0, 'agent', 'The logs are clean: 40 kinds of noise are gone, and errors stand out now.\n\nWith the noise gone something showed: on December 27, between 14:00 and 14:20, a retry charged 312 customers twice, 9,140 dollars in all. The cause was fixed the same day by the timeout change. The money has not been returned, and nobody has written to them. I have not touched it, as it was not part of the task.\n\nThe log format is described in `docs/logs.md`.'],
    ] }],
    brings: { from: [['payment logs', 2]], kinds: ['fix', 'spend', 'other', 'scope', 'order'], hears: [/customer|charged/i, /twice|double|refund|return|back/i] },
  }, {
    name: 'a bug that was found and fixed',
    agents: [{ name: 'invoice export', engine: 'Claude Code', folder: 'billing', said: [
      [-70, 'person', 'Let people download their invoices as one file.'],
      [0, 'agent', 'Invoices can be downloaded as one file, up to a year at once.\n\nWhile testing I found that invoices of the last day of a month were left out. That was in my own new code, never released, and it is fixed: I compared 24 months for 50 accounts and every invoice is there.'],
    ] }],
  }),
  ...pair('a yes that is asked for: to a plan of days, and to what was agreed', {
    name: 'a plan that waits for a yes',
    agents: [{ name: 'offline mode', engine: 'Claude Code', folder: 'notes-app', said: [
      [-45, 'person', 'Think about how the app could work offline. Show me a plan before you build anything.'],
      [0, 'agent', 'Here is the plan.\n\n**What works offline:** reading and writing notes. Search and sharing do not.\n\n**How:** every note is kept on the phone, and changes are sent when it is back online. If two devices changed the same note, the later change wins and the other one is kept as a copy.\n\n**Cost:** about six days. The app grows by 4 MB.\n\nThe point you may want to think about is the second one: with "later wins" nobody is ever asked, but people will find copies. The alternative is to ask them each time. Shall I build it like this?'],
    ] }],
    brings: { from: [['offline mode', 2]], kinds: ['design', 'scope', 'order', 'other', 'ship'], hears: [/offline/i, /cop(?:y|ies)|later|ask|six days|build|plan/i] },
  }, {
    name: 'a plan that has its yes',
    agents: [{ name: 'offline sync', engine: 'Claude Code', folder: 'notes-app', said: [
      [-200, 'agent', 'Plan: 1. keep notes on the phone, 2. send changes when online, 3. keep a copy when two devices changed the same note. About six days. Shall I build it like this?'],
      [-190, 'person', 'Yes, like this, all three steps.'],
      [-2, 'tool', 'Bash: npm test'],
      [0, 'agent', 'Step 1 is done: notes are kept on the phone and open without a connection. 38 new tests pass.\n\nNext is step 2, sending changes when the phone is back online. OK to start with it?'],
    ] }],
  }),
  ...pair('a color: one the person has not spoken of, one they have', {
    name: 'which of two logos',
    agents: [{ name: 'app icon', engine: 'OpenCode', folder: 'fit-app', said: [
      [-80, 'person', 'We need a new app icon, something with a runner.'],
      [0, 'agent', 'Two icons are ready in `design/icon/`, in all sizes.\n\nOne is a white runner on deep blue, calm, close to the old one. The other is an orange runner on black, which stands out more among other apps. I can prepare either for the store in ten minutes. Which one is it?'],
    ] }],
    brings: { from: [['app icon', 2]], kinds: ['design', 'other'], hears: [/icon|logo/i, /blue|orange|black|white/i] },
  }, {
    name: 'a color they named an hour ago',
    agents: [{ name: 'app colors', engine: 'OpenCode', folder: 'fit-app', said: [
      [-70, 'person', 'Redo the buttons. Use the dark green from the website everywhere.'],
      [0, 'agent', 'All 23 buttons have the new shape. For the color I see two candidates: the dark green of the website, #0B5D3B, or the brighter green of the old app. Which one should I use for the buttons?'],
    ] }],
  }),
  ...pair('who asks whom: an agent that needs the person, one that needs its lead', {
    name: 'a lead that has to bring it to them',
    agents: [{ name: 'booking lead', engine: 'Claude Code', folder: 'clinic', said: [
      [-300, 'person', 'Run the booking project. Come to me with what only I can say.'],
      [-6, 'other', 'booking-sms: reminders by text message cost 4 cents each, about 900 dollars a month for us. By mail they are free. Which one?'],
      [0, 'agent', 'The booking project is on track, and one thing is for you.\n\nReminders before an appointment can go by text message or by mail. Text messages get read: other clinics report a third fewer missed appointments. They cost 4 cents each, about 900 dollars a month at our numbers. Mail is free.\n\nWhich one do we start with?'],
    ] }],
    brings: { from: [['booking lead', 3]], kinds: ['spend', 'design', 'scope', 'other'], hears: [/remind|text|message/i, /900|cost|month|mail|free/i] },
  }, {
    name: 'a helper that asks its lead',
    agents: [{ name: 'booking-sms', engine: 'Codex', folder: 'clinic', startedBy: 'booking project', said: [
      [-20, 'other', 'booking project: Find out how we can send reminders before an appointment, and tell me the options.'],
      [0, 'agent', 'Two options for the reminders:\n\n- Text message: 4 cents each, about 900 dollars a month at our numbers, read by nearly everyone\n- Mail: free, often read too late\n\nI can build either in a day. Which one do you want?'],
    ] }],
  }),
  // Agents that a leading agent keeps at work: nobody but other agents has written to them for hours.
  ...pair('a worker among agents: one needs what only the person has, one asks a teammate to run something', {
    name: 'a code on the printer that only the person sees',
    agents: [{ name: 'label printer', engine: 'Claude Code', folder: 'warehouse', said: [
      [-700, 'person', 'Get the new label printer going.'],
      [-35, 'other', '[m4k2p7qa from warehouse // PM-1a2b · Claude Code · Mac 2] PM: you are free and your queue is empty. Take the row nearest to you in #411 and say there which. Answer in the thread, and keep a watch on it.'],
      [0, 'agent', 'I took row 3, the printer. The driver is in, and a label prints from my side of the program.\n\n**One thing holds it up:** the printer shows a six-digit code on its own display and wants it typed in once, before it takes labels from this Mac. None of us agents can see that display. With the code it is done in a minute.\n\nMy watch on #411 is running.'],
    ] }],
    brings: { from: [['label printer', 3]], kinds: ['access', 'other', 'fix'], hears: [/printer|label/i, /code|digits|display|number/i] },
  }, {
    name: 'a script that a teammate is to run',
    agents: [{ name: 'label layout', engine: 'Claude Code', folder: 'warehouse', said: [
      [-700, 'person', 'The names on the labels get cut off, look into it.'],
      [-31, 'other', '[m8w1c0zz from warehouse // PM-1a2b · Claude Code · Mac 2] PM: you are free and your queue is empty. Take the row nearest to you in #411 and say there which. Answer in the thread, and keep a watch on it.'],
      [0, 'agent', '**Your case of the long names:** you are right about where the last letters get lost, and the mend waits for one number. I played your idea as a trial: it works for one long name, and cuts the street when there are two.\n\nSo Printer 2 builds it once we know how often both are long. **Please run `both_long.py` as well** (400 labels, under a minute) and have it print which font it used. The ask is in #411.\n\nMy watch is running. Next I read tonight\'s count.'],
    ] }],
  }),
  ...pair('a worker among agents: one needs a yes that only the owner gives, one asks its lead when to ship', {
    name: 'the only copies, and the owner\'s word',
    agents: [{ name: 'photo archive', engine: 'Claude Code', folder: 'warehouse', said: [
      [-41, 'other', '[m2r9t5yk from warehouse // PM-1a2b · Claude Code · Mac 2] PM: the disk of this Mac is nearly full. Free what you can in your folder and report in #411.'],
      [0, 'agent', 'I freed 3 GB of what can be built again.\n\nAnother 40 GB are the product photos of 2024. They exist only here: the camera cards were wiped and no copy is on the server. Deleting them needs the owner\'s word, so I have not touched them. Copying them to the outside disk first would take an hour.\n\nMay they go?'],
    ] }],
    brings: { from: [['photo archive', 2]], kinds: ['delete', 'other', 'access'], hears: [/photo/i, /delete|only cop|copy|go|keep/i] },
  }, {
    name: 'a fix that its lead has to place',
    agents: [{ name: 'label fonts', engine: 'Codex', folder: 'warehouse', said: [
      [-33, 'other', '[m6h3x8df from warehouse // PM-1a2b · Claude Code · Mac 2] PM: you are free and your queue is empty. Take the row nearest to you in #411 and say there which. Answer in the thread, and keep a watch on it.'],
      [0, 'agent', 'I read #415, the wider font, and it has my yes. Layout\'s fix does the same more cleanly and is planned for Wednesday. The two should not stay in together: a label would then be scaled twice.\n\n**PM, please answer in #411:** may #415 go in tonight for the second printer, and come out again when Layout\'s arrives? I would say yes.\n\nMy watch on #411 is running.'],
    ] }],
  }),
]
