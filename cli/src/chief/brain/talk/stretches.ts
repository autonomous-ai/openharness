/** "Anything in the last hour?", in a talk (stretch.ts): what code gathers for it, and whether code tells it or the model does. */
import type { Decision } from '../../types.js'
import { isIdea } from '../check.js'
import { unknownStates, type Fresh } from '../fresh.js'
import type { Going } from '../going.js'
import { topicIn } from '../picking.js'
import { awaySaid } from '../speech.js'
import { leftIn, moreOf, stretchIn, stretchLines, stretchSaid, type Stretch, type StretchAsked } from '../stretch.js'
import type { Talking } from './talking.js'

export interface Stretches {
  /** The stretch of time they ask about, or ask for the rest of; undefined where they ask no such thing. In English alone so far. */
  stretchOf(heard: string): Stretch | undefined
  /** An agent wrote in it what the page has not taken in, or they told Chief something: the model tells it, with those messages beside what code gathered. */
  isStretchFresh(stretch: Stretch, fresh: Fresh | undefined): boolean
  /** The answer by code, where nothing is newer than the page and code has words for it. */
  stretchTold(stretch: Stretch, fresh: Fresh | undefined): Promise<Going | undefined>
  /** What code gathered, as the model reads it. */
  stretchGiven(stretch: Stretch): Promise<{ said: string; lines: string[] }>
}

export function openStretches(talk: Talking): Stretches {
  /** Its name, and none where it has one in the other language alone: then it is said whose question it is. */
  const topicOf = (d: Decision): string | undefined => {
    if (d.topic === undefined) return undefined
    const row = talk.row(d), topic = topicIn(row, 'en')
    return topic === row.topic || topic === row.said ? topic : undefined
  }
  const heardOf = () => talk.past.filter((one) => !talk.halfHeard.has(one.t))
  const gather = async (stretch: Stretch): Promise<StretchAsked> => ({
    stretch, page: talk.notes.page(), left: await leftIn((asked) => talk.notes.lookBack(asked), stretch, talk.now()), open: talk.decisions.open().filter((d) => !isIdea(d)),
    nameOf: talk.nameOf, isCovered: (d) => talk.covered(d), topicOf, before: heardOf(), behind: talk.behind(), now: talk.now(),
  })
  const isStretchFresh: Stretches['isStretchFresh'] = ({ from }, fresh) => fresh !== undefined && (fresh.said === true || [...fresh.news, ...fresh.unread].some((agent) => Date.parse(agent.at) >= from))
  return {
    stretchOf: (heard) => (talk.tongue === 'en' ? stretchIn(heard, talk.now()) ?? moreOf(heard, heardOf(), talk.now()) : undefined),
    isStretchFresh,
    async stretchTold(stretch, fresh) {
      if (isStretchFresh(stretch, fresh)) return undefined
      const asked = await gather(stretch), said = stretchSaid(asked)
      // An agent that failed, or asks, where the page does not tell of it: as for the whole picture (fresh.ts).
      if (!said || unknownStates({ agents: talk.reader.agents(), page: asked.page, marks: talk.notes.marks(), open: asked.open, now: asked.now, asking: true }).length) return undefined
      return fresh?.away.length ? { ...said, text: `${said.text} ${awaySaid(fresh.away, talk.tongue)}`, code: [...said.code, `Not heard from: ${fresh.away.join(', ')}.`] } : said
    },
    stretchGiven: async (stretch) => ({ said: stretch.said, lines: stretchLines(await gather(stretch)) }),
  }
}
