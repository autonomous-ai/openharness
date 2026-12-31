/**
 * One real answer for a tester's computer that has no key: npx tsx scripts/chief-one-answer.mts, on the computer that has Chief's key file.
 * It prints its address on this computer and waits a quarter of an hour for the one made-up question (src/chief/brain/testing/oneAnswer.ts).
 */
import { modelAccess } from '../src/chief/model.js'
import { ONE_MODEL, openOneAnswer } from '../src/chief/brain/testing/oneAnswer.js'

const WAIT_MS = 15 * 60_000
const say = (line: string): void => { console.log(line) }
// Ours alone: a model that the person set for themselves is no tester's.
const access = await modelAccess(say, () => ({})), talk = access?.minds?.talk
if (!access || talk?.model !== ONE_MODEL) {
  say('There is no key file for Chief here, so there is nothing to ask with.')
  process.exitCode = 1
} else {
  const relay = await openOneAnswer({ baseUrl: talk.baseUrl, key: () => access.key(), log: say })
  say(`OWN_RELAY=${relay.url} OWN_MODEL=${ONE_MODEL}`)
  const late = setTimeout(() => { say('Nobody asked in a quarter of an hour.'); void relay.close() }, WAIT_MS)
  process.exitCode = await relay.ended ? 0 : 1
  clearTimeout(late)
  await relay.close()
}
