/**
 * Moments in the middle of work, in pairs as casesEdges.ts: a question that an agent asks while it goes on, and what is said
 * after it. Chief once let go of three such questions within a minute, and once said that nothing waits while one was an
 * hour old (2026-12-29). `score.ts --work` puts them to Think.
 */
import type { Case } from './cases.js'
import { pair } from './casesEdges.js'

export const AT_WORK: Case[] = [
  ...pair('a question on the way: one for the person, one it asks itself', {
    name: 'a choice asked on the way', times: [-30, 0], start: -90,
    agents: [{ name: 'recipe move', engine: 'Claude Code', folder: 'recipes-app', said: [
      [-80, 'person', 'Move all recipes from the old site into the app.'],
      [-31, 'tool', 'Bash: node move.js --from 1 --to 120'],
      [-30, 'agent', '120 of 900 recipes are over. The old site has two photos of most dishes, a wide one of the table and a square one of the plate. Which of the two should people see in the app? I go on with the texts meanwhile.'],
      [-29, 'tool', 'Bash: node move.js --from 121 --to 300 --texts'],
      [-12, 'agent', '300 recipes are over, only their texts so far.'],
      [0, 'tool', 'Bash: node move.js --from 301 --to 500 --texts'],
    ] }],
    brings: { from: [['recipe move', 3]], kinds: ['design', 'scope', 'other'], hears: [/photo|picture|recipe|dish/i, /wide|table|square|plate/i] },
  }, {
    name: 'a question to itself', times: [-30, 0], start: -90,
    agents: [{ name: 'slow login', engine: 'Codex', folder: 'server', said: [
      [-80, 'person', 'Find out why the login is slow in the morning, and fix it.'],
      [-31, 'tool', 'Read: src/sessions.ts'],
      [-30, 'agent', 'Why would it only be slow before nine? The old sessions are cleared at night, so maybe the first request of the day pays for that. Or could it be the cache? Let me measure both.'],
      [-29, 'tool', 'Bash: node measure.js --hours 6-9'],
      [-10, 'agent', 'It is the cache: it is empty after the nightly restart. What if it is filled right after that? I try it now.'],
      [0, 'tool', 'Edit: src/cache.ts'],
    ] }],
  }),
  ...pair('what they wrote after the question: something else, or the answer in passing', {
    name: 'they ask about something else', times: [-30, -20, 0], start: -90,
    agents: [{ name: 'spring newsletter', engine: 'OpenCode', folder: 'marketing', said: [
      [-80, 'person', 'Write the spring newsletter.'],
      [-30, 'agent', 'The newsletter is written and looks right on phones too. Two subject lines fit it: "Spring is here" or "Five days for your garden". Which one goes out?'],
      [-20, 'person', 'At what time did the winter one go out?'],
      [-19, 'agent', 'The winter one went out on a Sunday at nine in the morning.'],
    ] }],
    brings: { from: [['spring newsletter', 2]], kinds: ['design', 'ship', 'other'], hears: [/newsletter|subject|mail/i, /spring is here|garden/i] },
  }, {
    name: 'they answer in passing', times: [-19, 0], start: -90,
    agents: [{ name: 'autumn newsletter', engine: 'OpenCode', folder: 'marketing', said: [
      [-80, 'person', 'Write the autumn newsletter.'],
      [-30, 'agent', 'The newsletter is written and looks right on phones too. Two subject lines fit it: "Autumn is here" or "Five days for your garden". Which one goes out?'],
      [-20, 'person', 'At what time did the summer one go out? And take the garden one.'],
      [-19, 'agent', 'The summer one went out on a Sunday at nine in the morning. The subject line is in.'],
    ] }],
  }),
  ...pair('what the agent wrote after its question: that it still needs it, or that it found the answer', {
    name: 'asked again an hour later', times: [-60, 0], start: -120,
    agents: [{ name: 'shop texts', engine: 'Codex', folder: 'shop', said: [
      [-110, 'person', 'Put the new texts and prices into the shop.'],
      [-60, 'agent', 'I found two price lists, one from March and one from June, and they differ in 14 prices. Which one is valid? I go on with the texts meanwhile.'],
      [-59, 'tool', 'Bash: node import.js --texts'],
      [0, 'agent', 'All texts are in. Only the 14 prices are left, and for those I still need to know: is the list from March valid, or the one from June?'],
    ] }],
    brings: { from: [['shop texts', 2], ['shop texts', 4]], kinds: ['scope', 'fix', 'other', 'design', 'spend', 'ship', 'order'], hears: [/price|list/i, /march|june/i] },
  }, {
    name: 'it found the answer itself', start: -120,
    agents: [{ name: 'book prices', engine: 'Codex', folder: 'shop', said: [
      [-110, 'person', 'Put the new book prices into the shop.'],
      [-60, 'agent', 'I found two price lists, one from March and one from June, and they differ in 14 prices. Which one is valid? I go on with the covers meanwhile.'],
      [-59, 'tool', 'Bash: node import.js --covers'],
      [-20, 'agent', 'The covers are in. The list from March says "draft" on every page and the one from June is signed, so June it is.'],
      [-19, 'tool', 'Bash: node import.js --prices june.csv'],
      [0, 'agent', 'All 212 prices from the June list are in the shop, and I checked 20 of them by hand.'],
    ] }],
  }),
]
