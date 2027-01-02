/** Chief's brain, put together: the decisions, the tools, and the two sessions that think and talk. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteFile } from '../../lib/secureState.js'
import { VERSION } from '../../version.js'
import { Book } from '../shared/book.js'
import type { ChiefList, OpenBrain, Trace } from '../types.js'
import { isIdea, isOpen } from './check.js'
import { openDecisions } from './decisions.js'
import { openInTheirs, writeTheirs } from './inTheirs.js'
import { fitOf } from './fits.js'
import { settledOf } from './settled.js'
import { isMisheard } from './nearName.js'
import { becomesOf } from './changed.js'
import { writeOneOrder } from './oneOrder.js'
import { topicElse } from './topics.js'
import { isOpenWhich } from './which.js'
import { openDelivery } from './deliver.js'
import { IDEAS_THINKS, openIdeas, type IdeaMind } from './ideas.js'
import { VOICES } from '../voices.js'
import { openLine, type Line } from './line/line.js'
import { isUrgent, rowsOf } from './list.js'
import { asking } from './look.js'
import { handles } from './names.js'
import { openNotes } from './notes.js'
import { pickedIn } from '../decide/advice.js'
import { openAuto, type Auto } from '../decide/auto.js'
import { isSmall } from '../decide/final.js'
import { openMode } from '../decide/mode.js'
import { openPast, type Past } from '../decide/past.js'
import { openTrainer, type Trainer } from '../decide/trainer.js'
import { openReach } from './reach.js'
import { prompt } from './prompts.js'
import { pickBeside } from '../decide/recall.js'
import { openOwn } from '../decide/own.js'
import { proposes } from '../decide/proposes.js'
import { openAway } from './away.js'
import { holdLooks, isCutOff, isLimited, LookFailed, reason, takesKey, untilFree, whenAsked, whenLimited } from './reason.js'
import { REPORT } from './report.js'
import { ASKED } from './askedFor.js'
import { bareOption } from './speech.js'
import { openEngine } from '../engine.js'
import { openSession, type Session } from './session.js'
import { chained, decisionStep, untraced } from './steps.js'
import { openTalk, TALK_HOLDS, TALK_RENEWS, type Talk } from './talk.js'
import { readsAs } from './reads.js'
import { bears } from './borne.js'
import { opensNothing } from './opens.js'
import { isQuoted } from './quotes.js'
import { unclaimed } from './claims.js'
import { isDone } from './done.js'
import { endsOf } from './gone.js'
import { isQuietOver } from './quietOver.js'
import { needsBy } from './needed.js'
import { isOrdered } from './orders.js'
import { picksBy } from './picks.js'
import { through } from './through.js'
import { whose } from './line/whose.js'
import { tellsIt } from './tellsIt.js'
import { otherPart } from './otherPart.js'
import { touchesIt } from './touchesIt.js'
import { isCalled, toWhom } from './toWhom.js'
import { lastsBy } from './effect.js'
import { openThink, THINK_HOLDS, THINKS, type Think } from './think.js'
import { openToldChief } from './toldChief.js'
import { openTools } from './tools.js'
import { accessOf, openMindDoor, openTalkDoor } from './door.js'
import { openOwnState, type Heard, type Mind } from '../shared/ownModel.js'
import { isMicHeld, watchMic } from './microphone.js'

/** Lines that are written together are told of together. */
const WROTE_MS = 100
/** What makes one more pressing than another is time and what its agent does: the list is looked at again after this. */
const LIST_MS = 30_000
/** One word is there by then, or this try gave nothing. */
/** The devices say within ten seconds whether this Chief is the one that thinks. With no word from them it is. */
const ALONE_MS = 30_000

const readText = (file: string): string | undefined => { try { return readFileSync(file, 'utf8') } catch { return undefined } }

export const openBrain: OpenBrain = async ({ book, reader, devices, model, log, trace: write = untraced, version = VERSION }) => {
  const { folder } = book
  const engine = openEngine({ folder, log })
  // One chain for all of them: what became of a decision points at its last step, whoever took that.
  const { trace, last } = chained(write)
  /** How far it has thought, for the Chief that thinks after it. */
  let to: string | undefined
  let telling: NodeJS.Timeout | undefined
  book.wrote = () => { telling ??= setTimeout(() => { telling = undefined; devices.wrote(to) }, WROTE_MS) }

  /** DECISIONS on the Pro is looked at again: from when there is one. */
  let show = (): void => {}
  let auto: Auto | undefined, line: Line | undefined
  const decisions = await openDecisions({
    book, reader, model: model.model, log, thinks: false, weighs: (d) => auto?.weighs(d) ?? 0,
    changed(now, before, why) {
      const step = decisionStep(now, before, (id) => handles(reader.agents()).get(id) ?? 'an agent that is gone', why)
      const from = last(now.id)
      if (step) trace({ kind: 'decision', ...step, agent: now.agent, decision: now.id, ...(from && { from: [from] }) })
      // What Chief would choose is there seconds after the question is, and then it is on its row.
      if (now.pick !== before?.pick || now.by !== before.by || now.beside !== before.beside) { show(); auto?.look(now.id) }
    },
  })
  const notes = await openNotes({ book, log }), modes = openMode(book)
  let talk: Talk | undefined
  /** What is sent and kept in a talk is part of it. */
  const inTalk: Trace = (step) => { const on = talk?.talking(); return trace({ ...(on && { talk: on }), ...step }) }
  // How each mind's own model does, for Harness Device (part 9). Their answers tell nothing of ours: reach.ts watches our server alone.
  const states = openOwnState(folder, log), heardOf = (mind: Mind) => (how: Heard): void => { states.heard(mind, how) }
  const isTheirs = (mind: Mind): boolean => model.minds?.[mind]?.isTheirs === true
  const accessFor = (mind: Mind) => accessOf(model, mind, heardOf(mind))
  /** Who talks with them is not who looks, so neither waits for the other. */
  const isApart = (model.minds?.talk ?? model).baseUrl !== accessFor('think').baseUrl
  /** What the talk asks for one word: whom words were for, whether they are through, what they answer, whether what Chief says is so, whether a message is what they want an agent to get, what cannot be taken back. On a model of theirs it is that one. */
  const word = model.minds?.word ? { ...model, ...model.minds.word, instead: { baseUrl: model.baseUrl, model: model.model, away: openAway({ gone: (why) => log(`reason: the model of the small questions does not answer (${why}): ours is asked beside it`) }), rests: openAway({ gone: (why) => log(`reason: ours refuses whatever it is asked (${why}): it is not asked a small question for a minute`) }) } } : accessFor('talk')
  const lasts = lastsBy(word, () => reader.agents().map(({ name }) => name))
  const theirs = openInTheirs(decisions, { ask: (of, tongue, signal) => writeTheirs(of, tongue, accessFor('think'), signal), tongue: () => talk?.tongue() })
  const delivery = openDelivery({ reader, decisions: theirs.decisions, asWritten: theirs.asWritten, devices, trace: inTalk, lasts, fits: (written, signal) => fitOf(written, word, signal), settles: (wanting, signal) => settledOf(wanting, word, signal), isOpen: (picked, signal) => isOpenWhich(picked, word, signal), needs: needsBy(word, log), picks: picksBy(word) })
  let think: { think: Think; session: Session; past: Past; trainer?: Trainer; ideas: IdeaMind } | undefined
  /** When they last asked for an idea and there was none, on whichever computer: for the Chief that thinks after this one, too. */
  let wished: number | undefined
  const reach = openReach({
    log, trace, changed: (isOut) => talk?.model(isOut, reach.until()),
    probe: (isUsedUp) => takesKey(model, isUsedUp),
  })
  // A test build says by itself that it runs, once: as soon as it can think. The owner had no other way to know (2026-12-29).
  const saidIn = join(folder, 'version')
  let isUnsaid = version.includes('-dev') && readText(saidIn) !== version
  const took = (is: boolean, until?: number): void => {
    reach.took(is, until)
    if (!is || !isUnsaid || !talk) return
    isUnsaid = false
    talk.isNew(version, () => { try { atomicWriteFile(saidIn, version, 'cache') } catch (error) { log(`the version was not kept (${errorKind(error)})`) } })
  }
  const untold = whenAsked(took)
  /** When a refusal of each kind was last in the log: every look may hear the same one. */
  const limits = new Map<string, number>(), unlimited = whenLimited((said) => {
    const [kind] = said.split(','), last = limits.get(kind!)
    if (last !== undefined && Date.now() - last < LIST_MS) return
    limits.set(kind!, Date.now())
    log(`reason: a model refuses (${said})`)
  })
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk?.turn() }, round: () => think?.think.round(), log, trace: inTalk })
  const usedUp = (until?: number): void => took(false, until)
  const door = await openTalkDoor(model, { isPlain: () => session.isAhead?.() === true || talk?.turn()?.isPlain === true, writes: () => { const turn = session.isAhead?.() ? undefined : talk?.turn(); if (turn) turn.isWriting = true }, heard: heardOf('talk'), usedUp, log })
  const ideasDoor = await openMindDoor(model, 'ideas', log, { heard: heardOf('ideas'), usedUp }), thinkDoor = await openMindDoor(model, 'think', log, { heard: heardOf('think'), usedUp })
  const session = openSession({ name: 'talk', engine, system: prompt('talk'), tools: tools.access('talk'), model: door.model, folder, log, onFresh: () => talk?.fresh(), holds: TALK_HOLDS, renews: TALK_RENEWS, midway: () => talk?.talking() !== undefined, trace, took: (is) => { if (!isTheirs('talk')) took(is) } })

  /** A Pro is plugged in at one of their computers: not before the devices have said so. */
  let isPlugged = false
  /** Whether it thinks here: undefined until the devices have said. */
  let isMine: boolean | undefined
  let turning: Promise<void> = Promise.resolve()
  let isOver = false
  /** The one that thinks may have no Pro of its own: its Chief opened last, and the Pro is at another. */
  const needsProgram = (): void => { if (isMine && isPlugged) engine.start() }
  /** Of the person's computers with Chief at work one thinks. The others show what it finds, and talk with the person. */
  const thinks = (on: boolean, from?: string): void => {
    clearTimeout(alone)
    if (isMine === on) return
    isMine = on
    if (!isOver) log(`think: ${on ? 'the Chief of this computer thinks' : 'another computer\'s Chief thinks'}`)
    decisions.thinks(on)
    needsProgram()
    turning = turning.then(async () => {
      if (!on) {
        const was = think
        think = undefined
        await Promise.all([was?.think.close(), was?.session.close(), was?.past.close(), was?.trainer?.close(), was?.ideas.close()])
        return
      }
      const own = openSession({ name: 'think', engine, system: prompt('think'), tools: tools.access('think'), model: thinkDoor.model, folder, log, holds: THINK_HOLDS, thinks: THINKS, waits: () => engine.file() ? untilFree() : engine.ready, trace, took: (is) => { if (!isTheirs('think')) took(is) } })
      const trained = model.decide && openOwn(model.decide)
      const past = openPast({ book, reader, decisions, access: accessFor('think'), checks: model, log, trace, pace: write.pace, told: () => think?.trainer?.look() })
      think = {
        session: own,
        think: openThink({
          folder, reader, decisions, notes, session: own, ask: asking(accessFor('think')), log, trace, from,
          recall: (d, all, signal) => pickBeside(d, [...decisions.past(), ...all], accessFor('think'), { signal }),
          own: trained && ((d, all, signal) => trained(d, [...decisions.past(), ...all], signal)),
          proposes: (asked, signal) => proposes(asked, model, signal),
          // Also where the pick stayed what it was: what is brought to them, or taken, waited for it.
          picked: (id) => { decisions.weighed(); auto?.look(id) },
          tongues: () => talk?.tongues() ?? [],
          toldChief: openToldChief({ book, folder }),
          reached(until) {
            to = until
            book.wrote?.()
          },
        }),
        past,
        trainer: model.decide && openTrainer({ book, decisions, past, decide: model.decide, log, trace }),
        // The third mind: a Claude Code of its own for each round, on a smarter model where there is one. It waits for nobody, and nobody for it.
        ideas: openIdeas({
          folder, reader, decisions, notes, ask: asking(accessFor('ideas')), log, trace, wished, tongues: () => talk?.tongues() ?? [], isPlugged: () => isPlugged && !!engine.file(), starting: () => think?.think.behind().starting !== false,
          looks: tools.looks,
          open: () => openSession({ name: 'ideas', engine, system: prompt('ideas'), tools: tools.access('ideas'), model: ideasDoor.model, folder, log, thinks: IDEAS_THINKS, trace }),
        }),
      }
    }).catch((error: unknown) => log(`think: it could not be ${on ? 'opened' : 'closed'} (${errorKind(error)})`))
  }
  const alone = setTimeout(() => thinks(true), ALONE_MS)
  void engine.ready.then(() => { if (!isOver && isPlugged) think?.ideas.look() })

  talk = openTalk({
    book, reader, decisions: theirs.decisions, notes, delivery, devices, session, log, trace, modes, about: last,
    // No agent asked for an idea of Chief's own, so nothing that is said to one answers it: it is held against what was written by itself (ideas.ts).
    still: (id, ms) => { const d = decisions.get(id); return (d && isIdea(d) ? undefined : think?.think.stillWaits(id, ms)) ?? Promise.resolve(true) },
    ideas: {
      next: async () => think?.ideas.next(),
      when: () => think?.ideas.when(),
      wish(at) {
        wished = Math.max(at, wished ?? 0)
        think?.ideas.wish(at)
      },
    },
    isElsewhere: model.minds?.talk !== undefined,
    isApart,
    isTheirs: model.minds?.talk?.isTheirs === true,
    isUrgent: (d) => isUrgent(d, (id) => reader.agent(id), Date.now()),
    behind: () => think?.think.behind() ?? { agents: 0, starting: isMine !== false },
    report: (asked) => reason({ ...asked, ...REPORT, access: accessFor('talk') }),
    standing: (asked) => reason({ ...asked, ...ASKED, access: accessFor('talk') }),
    isOut: reach.isOut,
    checkOut: reach.check,
    isCutOff,
    isLimited,
    whom: (asked, signal, byOurs) => toWhom(asked, word, signal, byOurs),
    through: (asked, signal) => through(asked, word, signal),
    aside: (asked, signal) => whose(asked, word, signal),
    reads: (asked, signal) => readsAs(asked, word, signal),
    bears: (asked, signal) => bears(asked, accessFor('talk'), signal),
    touches: (asked, signal) => touchesIt(asked, word, signal),
    tells: (asked, signal) => tellsIt(asked, word, signal),
    otherPart: (asked, signal) => otherPart(asked, word, signal),
    opensNothing: (asked, signal) => opensNothing(asked, word, signal),
    wroteSo: (asked, signal) => isQuoted(asked, word, signal),
    isDone: (asked, signal) => isDone(asked, word, signal),
    ends: (asked, signal) => endsOf(asked, word, signal),
    isQuietOver: (said, signal) => isQuietOver(said, word, signal),
    claims: (asked, signal) => unclaimed(asked, word, signal),
    orders: (asked, signal) => isOrdered(asked, word, signal),
    called: (asked, signal) => isCalled(asked, word, signal),
    isMisheard: (asked, signal) => isMisheard(asked, word, signal),
    becomes: (asked, signal) => becomesOf(asked, word, signal),
    oneOrder: (asked, signal) => writeOneOrder(asked, accessFor('talk'), signal),
    asWritten: theirs.asWritten,
    topicElse: (asked, signal) => topicElse(asked, accessFor('think'), signal),
    tryNow: () => { void reach.tryNow() },
    isMicHeld: () => isMicHeld(),
    watchMic: (told) => watchMic(told, { log }),
    ended: () => auto?.look(),
    onLive: () => line?.isBusy() === true,
    heardThere: (agent, message) => line?.hasHeard(agent, message) === true,
  })
  // LIVE is no part of the talk: they speak with their agents themselves. It reads the files for itself, and what it writes is told of as Chief's own is.
  const lines = new Book(folder)
  lines.wrote = () => book.wrote?.()
  line = openLine({
    book: lines, reader, decisions, devices, access: door.model, voices: VOICES.map(({ id }) => id), log, trace,
    tongue: () => talk!.tongue(), isTalking: () => talk!.talking() !== undefined, whose: (asked, signal) => whose(asked, word, signal), watchMic: (told) => watchMic(told, { log }), wrote: () => talk!.shared(),
  })
  talk.meets()
  let shown: string | undefined, picking: NodeJS.Timeout | undefined
  /** Sent again when a row came, went or moved, or Chief's choice for one or the mode is another; and with why each stands there, for whoever watches. */
  show = () => {
    const mode = modes.get(), open = decisions.open(), all = rowsOf(decisions.rows(), reader, Date.now(), mode), rows = all.map(({ why: _, ...row }) => ({ ...row, options: decisions.get(row.id)?.options.map(bareOption) })), now = `${mode} ${JSON.stringify(rows)}`
    // The look's pick is Chief's after a while, with nobody writing anything.
    const soon = Math.min(...open.map((d) => pickedIn(d, Date.now())).filter((ms) => ms > 0))
    clearTimeout(picking)
    if (Number.isFinite(soon) && !isOver) picking = setTimeout(show, soon)
    if (now === shown) return
    shown = now
    void devices.list(rows, mode)
    try {
      atomicWriteFile(join(folder, 'list.json'), JSON.stringify({ at: new Date().toISOString(), rows: all.map(({ id, topic, agent, why }) => ({ id, topic, agent, why })) } satisfies ChiefList), 'cache')
    } catch (error) { log(`the list was not written for who watches (${errorKind(error)})`) }
  }
  /** The person's words come first at another computer too: the model is the same. */
  let given: (() => void) | undefined
  const giveWay = (is: boolean): void => {
    given?.()
    given = is ? holdLooks(isApart) : undefined
    if (!is) auto?.look()
  }
  auto = openAuto({
    reader, decisions, devices, modes, log, trace,
    isHere: () => isMine === true && think !== undefined, isTalking: () => talk!.talking() !== undefined || given !== undefined || line!.isBusy(),
    isWith: (agent) => talk!.talkingWith() === agent,
    picking: (id) => think?.think.isPicking(id),
    still: (id, ms) => think?.think.stillWaits(id, ms) ?? Promise.resolve(false),
    small: async (d) => {
      const said = (await reader.read(d.agent, { before: d.message + 1, limit: 1 })).find(({ n }) => n === d.message), until = new AbortController().signal
      // What a yes of their own would first be read back for (deliver.ts) never goes with none.
      const [is, isGrave] = await Promise.all([isSmall(d, said, model, until), lasts({ d, chosen: d.options[d.pick]!, ...(said && { wrote: said.text }) }, until)])
      return is && isGrave === false
    },
  })
  const unfollow = decisions.follow(() => { show(); talk!.changed(); line!.look() }), unfollowMode = modes.follow(() => { show(); auto!.look() })
  // What was put off waits on a timer, and none counts the time that this Mac slept.
  const looking = setInterval(() => { show(); auto!.look(); talk!.changed() }, LIST_MS)
  show()
  if (isUnsaid) void reach.tryNow()

  return {
    line(told) {
      if ('localPro' in told) return engine.start()
      if ('pro' in told && told.pro) engine.start()
      if ('thinks' in told) thinks(told.thinks, told.from)
      else if ('shared' in told) { for (const part of [modes, decisions, notes, talk!, think?.think]) part?.shared(); line!.shared(); show() }
      // As they tapped it at the Pro: nothing is said to it.
      else if ('mode' in told) modes.set(told.mode)
      else if ('taken' in told) decisions.taken(told.taken)
      else if ('talks' in told) giveWay(told.talks)
      else if ('plugged' in told) {
        isPlugged = told.plugged
        needsProgram()
        // What they had asked for, or is due, waited for it.
        if (isPlugged) think?.ideas.look()
      }
      else if (!line!.takes(told)) talk!.line(told)
    },
    async close() {
      unfollow()
      unfollowMode()
      isOver = true
      thinks(false)
      giveWay(false)
      clearInterval(looking)
      clearTimeout(picking)
      untold()
      unlimited()
      reach.close()
      await Promise.all([auto!.close(), line!.close()])
      theirs.close()
      decisions.stop()
      await Promise.all([talk!.close(), turning, session.close(), engine.close()])
      clearTimeout(telling)
      await Promise.all([tools.close(), door.close(), ideasDoor.close(), thinkDoor.close()])
    },
  }
}
