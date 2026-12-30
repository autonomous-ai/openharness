/**
 * Claude Code's restart read (#6038): the launch words a conversation's own file gives its restart. The fixtures are cut
 * from the kit's real 2.1.357 records on the stubs (made-up text, ids and paths); the records the tests add are copies of
 * theirs, so every field is one Claude Code writes.
 */
import { mkdtempSync, readFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundaryChanged } from '../../lib/transcriptBoundary.js'
import { scanRecordsBackward } from '../../lib/transcriptTail.js'
import { READ_BYTES, RECORD_BYTES } from '../worker/restartProtocol.js'
import { claudeRestartArgs } from './restartProfile.js'

type Rec = Record<string, any>
const SID = '7c6e2f10-6038-4000-8000-000000000001'

const fixture = (name: string): Rec[] => readFileSync(new URL(`./__fixtures__/restart-${name}-2.1.357.jsonl`, import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((line) => JSON.parse(line))
const textOf = (r: Rec): string => typeof r.message?.content === 'string' ? r.message.content : ''
/** The records up to the first whose own text holds [words], that one too. */
const through = (records: Rec[], words: string): Rec[] => {
  const at = records.findIndex((r) => textOf(r).includes(words))
  if (at < 0) throw new Error(`no record holds ${words}`)
  return records.slice(0, at + 1)
}
/** [records] with each one [pick] chooses changed by [change], on a copy. */
const edited = (records: Rec[], pick: (r: Rec) => boolean, change: (r: Rec) => void): Rec[] =>
  records.map((r) => { const copy = structuredClone(r); if (pick(copy)) change(copy); return copy })

const EFFORT = fixture('effort')
const S1 = fixture('two-sessions'), S2 = fixture('two-sessions-other')
const PICKER = fixture('picker'), AUTO = fixture('auto'), UNKNOWN = fixture('unknown'), CLEAR = fixture('clear')
const SUBAGENT = fixture('subagent')

// Real records the tests copy: a typed prompt, a reply, an ultrathink turn's attachment, a skill's two records, the end
// of ultracode, and an /effort's caveat, command and output.
const PROMPT = EFFORT.find((r) => textOf(r) === 'Made-up prompt (t4).')!
const REPLY = EFFORT.find((r) => r.type === 'assistant')!
const ULTRATHINK = EFFORT.find((r) => r.attachment?.type === 'ultrathink_effort')!
const SKILL = EFFORT.filter((r) => r.promptId && r.promptId === EFFORT.find((s) => textOf(s).startsWith('<command-message>lowskill'))?.promptId
  && r.type === 'user')
const EXIT = EFFORT.find((r) => r.attachment?.type === 'ultra_effort_exit')!
const ENTER = EFFORT.find((r) => r.attachment?.type === 'ultra_effort_enter')!
const MAX_TRIPLE = (() => {
  const output = EFFORT.findIndex((r) => textOf(r).startsWith('<local-command-stdout>Set effort level to max'))
  return EFFORT.slice(output - 2, output + 1)
})()

let made = 0
const fresh = (): string => `0000aaaa-6038-4000-8000-${(++made).toString(16).padStart(12, '0')}`
/** Records in their order, each linked to the one before it as Claude Code links them. */
const linked = (...groups: Rec[][]): Rec[] => {
  const out = groups.flat().map((r) => structuredClone(r))
  for (let i = 1; i < out.length; i++) if ('parentUuid' in out[i]) out[i].parentUuid = out[i - 1].uuid
  return out
}
/** One turn of the agent's own: its prompt (a skill's, if asked), an ultrathink's attachment if asked, and one reply at
 *  [level] written as [records] records of one message. */
const turn = (level: string, { ultrathink = false, skill = false, records = 1 } = {}): Rec[] => {
  const promptId = fresh()
  const prompt = skill ? SKILL.map((r) => ({ ...r, uuid: fresh(), promptId }))
    : [{ ...PROMPT, uuid: fresh(), promptId, message: { ...PROMPT.message, content: 'Made-up prompt.' } }]
  const marker = ultrathink ? [{ ...ULTRATHINK, uuid: fresh() }] : []
  const id = `msg_6038${made.toString().padStart(8, '0')}`
  const replies = Array.from({ length: records }, () => ({ ...REPLY, uuid: fresh(), effort: level, message: { ...REPLY.message, id } }))
  return [...prompt, ...marker, ...replies]
}
/** A copy of a real command's three records, its own promptId, each [change]d. */
const again = (records: Rec[], change: (r: Rec) => void = () => {}): Rec[] => {
  const promptId = fresh()
  return records.map((r) => { const copy = { ...structuredClone(r), uuid: fresh(), promptId }; change(copy); return copy })
}

let dir: string | undefined
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
  vi.restoreAllMocks()
})
const fileOf = (content: Rec[] | string): string => {
  dir ??= mkdtempSync(join(tmpdir(), 'claude-restart-'))
  const path = join(dir, `${SID}.jsonl`)
  writeFileSync(path, typeof content === 'string' ? content : content.map((r) => JSON.stringify(r)).join('\n') + '\n')
  return path
}
const askOf = (content: Rec[] | string, cliVersion: string | null = '2.1.357', launchMode = false) =>
  ({ sessionId: SID, transcriptPath: fileOf(content), cliVersion, launchMode })
const read = (content: Rec[] | string, cliVersion: string | null = '2.1.357') =>
  claudeRestartArgs(askOf(content, cliVersion), performance.now() + 10_000)
const readKept = (content: Rec[], kept: { effort: string; at: number }) => claudeRestartArgs({ ...askOf(content), kept }, performance.now() + 10_000)
/** The read of a restart whose launch names a model setting no reply records (`opusplan`, worker/restartProtocol.ts). */
const readOnMode = (content: Rec[] | string) => claudeRestartArgs(askOf(content, '2.1.357', true), performance.now() + 10_000)

/** A proxy's own ids for Opus 4.6, as Bedrock and Vertex name it (2.1.357's binary holds both forms). */
const BEDROCK = 'us.anthropic.claude-opus-4-6-v1:0', VERTEX = 'claude-opus-4-6@20250805'
const PROXY_IDS = [BEDROCK, 'anthropic.claude-opus-4-6-v1:0', VERTEX]
/** Every first-party Claude model id in Claude Code 2.1.357's binary (the linux-arm64 package): its strings read as UTF-8
 *  and as UTF-16LE, each `claude-` word cut by the ids' own grammar (family, version, date, `-latest`, `[1m]`), as its
 *  strings sit packed with no quote between them. Left out: its Bedrock (`us.anthropic.…`, `…-v1:0`) and Vertex (`…@date`)
 *  forms, 32 in all, and two words that are no id (`claude-0`, `x-claude-1p-request-class`). Some, such as `claude-3`, are
 *  prefixes it matches others by. */
const CLAUDE_2_1_357_IDS = [
  'claude-2.0', 'claude-2.1', 'claude-3', 'claude-3-5-haiku', 'claude-3-5-haiku-latest', 'claude-3-5-sonnet',
  'claude-3-5-sonnet-20240620', 'claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-latest', 'claude-3-7-sonnet',
  'claude-3-7-sonnet-latest', 'claude-3-haiku-20240307', 'claude-3-opus', 'claude-3-opus-20240229', 'claude-3-opus-latest',
  'claude-3-sonnet-20240229', 'claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-1[1m]', 'claude-fable-5-2',
  'claude-haiku-3-5', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-opus-4', 'claude-opus-4-0',
  'claude-opus-4-1', 'claude-opus-4-20250514', 'claude-opus-4-5', 'claude-opus-4-6', 'claude-opus-4-6[1m]', 'claude-opus-4-7',
  'claude-opus-4-8', 'claude-opus-4-8[1m]', 'claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-3-7',
  'claude-sonnet-4', 'claude-sonnet-4-0', 'claude-sonnet-4-5', 'claude-sonnet-4-5-20250929[1m]', 'claude-sonnet-4-6',
  'claude-sonnet-4-6[1m]', 'claude-sonnet-5', 'claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5[1m]',
]
/** Its model aliases: the families its `--model` help and its texts name ('fable', 'opus', 'sonnet', 'haiku'), those
 *  "whose model depends on the release or settings (best, opusplan, default)", and the `[1m]` forms its strings hold. */
const CLAUDE_2_1_357_ALIASES = ['default', 'best', 'fable', 'opus', 'sonnet', 'haiku', 'opusplan', 'fable[1m]', 'opus[1m]', 'sonnet[1m]', 'opusplan[1m]']
/** [records] with each own reply on [model]. */
const repliedOn = (model: string, records: Rec[]): Rec[] =>
  edited(records, (r) => r.type === 'assistant' && r.message.model !== '<synthetic>', (r) => { r.message.model = model })
/** S1 to its `/model sonnet`, newer than its last reply, typed as `/model [name]`, which its output quotes. */
const pickedAs = (name: string): Rec[] => edited(through(S1, 'Set model to `Sonnet 5.6`'), (r) => /<command-args>sonnet|`Sonnet 5.6`/.test(textOf(r)), (r) => {
  r.message.content = r.message.content.replace('<command-args>sonnet', `<command-args>${name}`).replace('`Sonnet 5.6`', `\`${name}\``)
})

describe('what a Claude Code conversation runs now, as its restart\'s launch words (#6038)', () => {
  it('the newest /effort record wins over the replies before it', async () => {
    // t0 ran at medium, then `/effort xhigh`.
    expect(await read(through(EFFORT, 'Set effort level to xhigh'))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  // #6412: Claude Code 2.1.358 writes no record of an `/effort` made while it works; only the next turn's replies say it.
  it('a turn begun after the record wins over it: a level changed in a turn is in no record', async () => {
    const xhigh = through(EFFORT, 'Set effort level to xhigh')
    expect(await read(linked(xhigh, turn('xhigh'), turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'replies' })
    // The first turn at the new level is enough, however many ran at the old one, with a record or none.
    const six = (level: string) => Array.from({ length: 6 }, () => turn(level))
    expect(await read(linked(xhigh, ...six('xhigh'), turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'replies' })
    expect(await read(linked(...six('high'), turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'replies' })
    expect(await read(linked(through(PICKER, 'with `high` effort'), turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'replies' })
    expect(await read(linked(through(AUTO, 'Effort level set to auto'), ...six('high'), turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'auto' })
    expect(await read(linked(through(EFFORT, 'Ultracode on'), [{ ...EXIT, uuid: fresh() }], ...six('max'), turn('low'))))
      .toEqual({ args: ['--effort', 'low'], rule: 'replies' })
    // Past a turn the walk reads only commands' lines: a record newer than every turn still wins.
    expect(await read(linked(...six('low'), xhigh))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  // #6412: the row alone knows a level chosen in a turn until the next one begins.
  it('a level chosen in the newest turn wins over all before it, and gives way to a turn or a record of later', async () => {
    const at = Date.parse('2026-12-29T04:00:00Z')
    const dated = (records: Rec[], from: number): Rec[] => records.map((r, i) => ({ ...r, timestamp: new Date(from + i * 10).toISOString() }))
    const before = dated(linked(through(EFFORT, 'Set effort level to xhigh'), turn('xhigh')), at - 60_000)
    const kept = { effort: 'low', at }
    const low = { args: ['--effort', 'low'], rule: 'kept' }
    expect(await readKept(before, kept)).toEqual(low)
    // Its turn went on answering at its own level; an ultrathink's or a skill's turn after says nothing.
    const [prompt, answer] = turn('xhigh')
    expect(await readKept([...before, ...dated([prompt!], at - 100), ...dated([answer!], at + 100)], kept)).toEqual(low)
    expect(await readKept([...before, ...dated(turn('max', { ultrathink: true }), at + 100)], kept)).toEqual(low)
    expect(await readKept([...before, ...dated(turn('medium'), at + 100)], kept)).toEqual({ args: ['--effort', 'medium'], rule: 'replies' })
    expect(await readKept([...before, ...dated(linked(again(MAX_TRIPLE)), at + 100)], kept)).toEqual({ args: ['--effort', 'max'], rule: 'command' })
    expect(await readKept(before, { effort: 'auto', at })).toEqual({ args: [], rule: 'auto' })
    expect(await readKept(before, { effort: 'ultracode', at })).toEqual({ args: ['--effort', 'ultracode'], rule: 'kept' })
    expect(await readKept(before, { effort: 'minimal', at })).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  // A turn that compacts by itself writes its summary as a `user` record: nobody's prompt.
  it('a compact in a turn begins none: neither the level chosen in it nor a record before it is lost', async () => {
    const at = Date.parse('2026-12-29T04:00:00Z')
    const summary = () => ({ ...PROMPT, uuid: fresh(), isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'Made-up summary.' } })
    const dated = (records: Rec[], from: number): Rec[] => records.map((r, i) => ({ ...r, timestamp: new Date(from + i * 10).toISOString() }))
    const [prompt, answer] = turn('xhigh'), [, more] = turn('xhigh')
    const compacted = [...dated([prompt!, answer!], at - 1_000), ...dated([summary(), more!], at + 100)]
    expect(await readKept(compacted, { effort: 'low', at })).toEqual({ args: ['--effort', 'low'], rule: 'kept' })
    const [asked, mark, thought] = turn('max', { ultrathink: true }), [, on] = turn('max')
    expect(await read(linked(through(EFFORT, 'Set effort level to xhigh'), [asked!, mark!, thought!, summary(), on!])))
      .toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  it('a kept level stands past later turns at that level, over an older record', async () => {
    const at = Date.parse('2026-12-29T04:00:00Z')
    const dated = (records: Rec[], from: number): Rec[] => records.map((r, i) => ({ ...r, timestamp: new Date(from + i * 10).toISOString() }))
    const before = dated(linked(through(EFFORT, 'Ultracode on'), turn('high')), at - 60_000)
    expect(await readKept([...before, ...dated(turn('low'), at + 100)], { effort: 'low', at })).toEqual({ args: ['--effort', 'low'], rule: 'kept' })
  })

  it('on a mode\'s launch, a kept level leaves the model picked before it', async () => {
    const at = Date.parse('2026-12-29T04:00:00Z')
    const old = [...through(S1, 'Set model to `Sonnet 5.6`'), ...turn('high')].map(r => ({ ...r, timestamp: new Date(at - 60_000).toISOString() }))
    const plain = (await readOnMode(old))!
    expect(plain.args).toContain('--model')
    const kept = await claudeRestartArgs({ ...askOf(old, '2.1.357', true), kept: { effort: 'low', at } }, performance.now() + 10_000)
    expect(kept).toEqual({ args: ['--effort', 'low', ...plain.args.slice(plain.args.indexOf('--model'))], rule: 'kept' })
  })

  it('an ultracode begun in a turn is known by the next one\'s mark, until its end', async () => {
    const enter = { ...ENTER, uuid: fresh() }, [prompt, answer] = turn('high')
    expect(await read(linked(turn('high'), [prompt!, enter, answer!], turn('high')))).toEqual({ args: ['--effort', 'ultracode'], rule: 'command' })
    expect(await read(linked([prompt!, enter, answer!], [{ ...EXIT, uuid: fresh() }], turn('high')))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('an ultrathink\'s and a typed skill\'s turn after the record say nothing of the session\'s own level', async () => {
    const xhigh = through(EFFORT, 'Set effort level to xhigh')
    expect(await read(linked(xhigh, turn('max', { ultrathink: true }), turn('low', { skill: true })))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    // Ultracode's replies name the level it runs over, never ultracode.
    expect(await read(linked(through(EFFORT, 'Ultracode on'), turn('max'), turn('max')))).toEqual({ args: ['--effort', 'ultracode'], rule: 'command' })
  })

  it('max and the picker\'s "with X effort" count as records', async () => {
    expect(await read(through(EFFORT, 'Set effort level to max'))).toEqual({ args: ['--effort', 'max'], rule: 'command' })
    expect(await read(through(PICKER, 'with `high` effort')))
      .toEqual({ args: ['--effort', 'high', '--model', 'claude-sonnet-5-6'], rule: 'command' })
    expect(await read(through(EFFORT, 'with `high` effort')))
      .toEqual({ args: ['--effort', 'high', '--model', 'claude-opus-5-6'], rule: 'command' })
  })

  it('an /effort record holds across a /model that names no effort', async () => {
    expect(await read(through(S1, 'Set model to `Sonnet 5.6`')))
      .toEqual({ args: ['--effort', 'xhigh', '--model', 'sonnet'], rule: 'command' })
    expect(await read(S1)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  it('ultracode where its Claude Code takes it, else xhigh', async () => {
    const on = through(EFFORT, 'Ultracode on')
    expect(await read(on, '2.1.357')).toEqual({ args: ['--effort', 'ultracode'], rule: 'command' })
    expect(await read(on, '2.1.209')).toEqual({ args: ['--effort', 'ultracode'], rule: 'command' })
    expect(await read(on, '2.1.205')).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    expect(await read(on, null)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  it('/effort ultracode off is a record of the level it stays at', async () => {
    // 2.1.357's words, beside `Ultracode on (this session only):` in its binary. No ultra_effort_exit came after the on.
    const off = again(through(EFFORT, 'Ultracode on').slice(-3), (r) => {
      if (textOf(r).startsWith('<command-name>')) r.message.content = r.message.content.replace(/<command-args>[^<]*/, '<command-args>ultracode off')
      if (textOf(r).startsWith('<local-command-stdout>')) r.message.content = '<local-command-stdout>Ultracode off. Effort stays high.</local-command-stdout>'
    })
    expect(await read(linked(through(EFFORT, 'Ultracode on'), off))).toEqual({ args: ['--effort', 'high'], rule: 'command' })
  })

  it('an ultracode ended by ultra_effort_exit passes max', async () => {
    const ended = linked(through(EFFORT, 'Ultracode on'), [{ ...EXIT, uuid: fresh() }])
    expect(await read(ended)).toEqual({ args: ['--effort', 'max'], rule: 'command' })
    expect(await read(linked(ended, turn('low')))).toEqual({ args: ['--effort', 'low'], rule: 'replies' })
  })

  it('auto with replies since: the newest turn\'s level; with none: an answer with no --effort, not null', async () => {
    expect(await read(AUTO)).toEqual({ args: ['--effort', 'medium'], rule: 'auto' })
    expect(await read(linked(AUTO, turn('high'), turn('low'), turn('high')))).toEqual({ args: ['--effort', 'high'], rule: 'auto' })
    // The xhigh reply before it is not looked for: auto removed that level. The file decided the model's default, so the
    // answer passes no --effort and the restart drops the launch's own level.
    expect(await read(through(AUTO, 'Effort level set to auto'))).toEqual({ args: [], rule: 'auto' })
  })

  it('a /model newer than the last reply names the model, by its args or the picker\'s exact name; another name, none', async () => {
    expect(await read(through(EFFORT, 'Set model to `Sonnet 5.6` and saved')))
      .toEqual({ args: ['--effort', 'ultracode', '--model', 'sonnet'], rule: 'command' })
    const picked = through(PICKER, 'with `medium` effort')
    expect(await read(picked)).toEqual({ args: ['--effort', 'medium', '--model', 'claude-sonnet-5-6'], rule: 'command' })
    const other = edited(picked, (r) => textOf(r).includes('with `medium` effort'), (r) => {
      r.message.content = r.message.content.replace('`Sonnet 5.6`', '`Sonnet 5.6 Turbo`')
    })
    expect(await read(other)).toEqual({ args: ['--effort', 'medium'], rule: 'command' })
    const shaped = edited(through(S1, 'Set model to `Sonnet 5.6`'), (r) => textOf(r).includes('Sonnet'), (r) => {
      r.message.content = r.message.content.replace('`Sonnet 5.6`', '`a$b`')
    })
    const typed = edited(shaped, (r) => textOf(r).includes('<command-args>sonnet'), (r) => {
      r.message.content = r.message.content.replace('<command-args>sonnet', '<command-args>a$b')
    })
    expect(await read(typed)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  // An account on its own key through a proxy (a base URL in its settings.json): its replies record the proxy's own id. On
  // a subscription Claude Code can't run it, so a restart there keeps the launch's own --model, as before #6038.
  it('a newest own reply on a proxy\'s own id keeps the launch\'s model; the effort is still the file\'s', async () => {
    for (const model of PROXY_IDS) {
      expect(await read(repliedOn(model, linked(turn('high'), turn('high')))), model).toEqual({ args: ['--effort', 'high'], rule: 'replies', keepModel: true })
      expect(await read(repliedOn(model, through(EFFORT, 'Set effort level to xhigh'))), model)
        .toEqual({ args: ['--effort', 'xhigh'], rule: 'command', keepModel: true })
      expect(await read(repliedOn(model, through(AUTO, 'Effort level set to auto'))), model).toEqual({ args: [], rule: 'auto', keepModel: true })
    }
    // Only the newest own reply counts: Claude Code resumes on its model.
    expect(await read(linked(repliedOn(BEDROCK, linked(turn('high'))), turn('high')))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    expect(await read(linked(turn('high'), repliedOn(VERTEX, linked(turn('high')))))).toEqual({ args: ['--effort', 'high'], rule: 'replies', keepModel: true })
    // On a launch on a mode its own --model stays anyway (worker/restartProtocol.ts keptArgs).
    expect(await readOnMode(repliedOn(BEDROCK, linked(turn('high'), turn('high'))))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('a pick of a name neither of Claude Code\'s own shape nor its alias names no model', async () => {
    for (const name of [...PROXY_IDS, 'claude-opus-4-6-v1:0', 'Claude-Opus-4-6', 'gpt-5.5', 'turbo']) {
      expect(await read(pickedAs(name)), name).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    }
    // After the last reply, which ran on the proxy's id: the launch's model stays, though an /effort came after the pick.
    expect(await read(repliedOn(BEDROCK, pickedAs(BEDROCK)))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command', keepModel: true })
    expect(await read(linked(repliedOn(VERTEX, pickedAs(BEDROCK)), MAX_TRIPLE))).toEqual({ args: ['--effort', 'max'], rule: 'command', keepModel: true })
    // A pick of Claude Code's own after it names its model.
    expect(await read(repliedOn(BEDROCK, pickedAs('opus')))).toEqual({ args: ['--effort', 'xhigh', '--model', 'opus'], rule: 'command' })
  })

  it('every Claude model id and alias 2.1.357 lists is its own: a reply on it is resumed on, a pick of it passed', async () => {
    for (const model of CLAUDE_2_1_357_IDS) {
      expect(await read(repliedOn(model, linked(turn('high')))), model).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
      expect(await read(pickedAs(model)), model).toEqual({ args: ['--effort', 'xhigh', '--model', model], rule: 'command' })
    }
    for (const alias of CLAUDE_2_1_357_ALIASES) {
      expect(await read(pickedAs(alias)), alias).toEqual({ args: ['--effort', 'xhigh', ...alias === 'default' ? [] : ['--model', alias]], rule: 'command' })
    }
  })

  it('a typed /model whose output does not confirm it is no record: it reads further back', async () => {
    // S1's `/model sonnet`, answered with a refusal (its tail as 2.1.357's binary holds it) or with the picker's "Kept".
    const refused = (words: string) => edited(through(S1, 'Set model to `Sonnet 5.6`'), (r) => textOf(r).includes('Set model to `Sonnet 5.6`'), (r) => {
      r.message.content = `<local-command-stdout>${words}</local-command-stdout>`
    })
    expect(await read(refused('"sonnet" is not a recognized model id.'))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    expect(await read(refused('Kept model as `Sonnet 5.6`'))).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    // An older confirmed /model, still newer than the last reply, names the model.
    const older = linked(through(S1, 'Set model to `Sonnet 5.6`'), again(through(S1, 'Set model to `Sonnet 5.6`').slice(-3), (r) => {
      if (textOf(r).startsWith('<command-name>')) r.message.content = r.message.content.replace('<command-args>sonnet', '<command-args>haiku')
      if (textOf(r).startsWith('<local-command-stdout>')) r.message.content = '<local-command-stdout>"haiku" is not a recognized model id.</local-command-stdout>'
    }))
    expect(await read(older)).toEqual({ args: ['--effort', 'xhigh', '--model', 'sonnet'], rule: 'command' })
  })

  it('a /model older than the last reply names none', async () => {
    expect(await read(S1)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    // `/model haiku`, then a reply on haiku: Claude Code keeps the reply's model.
    expect((await read(through(EFFORT, 'Made-up prompt (t6).')))?.args).not.toContain('--model')
  })

  // A reply names only the model its turn ran: under `opusplan` Opus in plan mode and Sonnet outside it. So on a launch on
  // one, the pick is what tells the restart the session left it (worker/restartProtocol.ts keptArgs).
  it('a launch on a mode: the newest /model names its model, older than the last reply too', async () => {
    expect(await readOnMode(S1)).toEqual({ args: ['--effort', 'xhigh', '--model', 'sonnet'], rule: 'command' })
    // `/model haiku`, then replies on haiku.
    expect(await readOnMode(through(EFFORT, 'Made-up prompt (t6).'))).toEqual({ args: ['--effort', 'max', '--model', 'haiku'], rule: 'command' })
    // Past 5 replies and an /effort record, the walk still finds it, parsing no reply.
    const parse = vi.spyOn(JSON, 'parse')
    const late = linked(through(S1, 'Set model to `Sonnet 5.6`'), ...Array.from({ length: 6 }, () => turn('high')), MAX_TRIPLE)
    expect(await readOnMode(late)).toEqual({ args: ['--effort', 'max', '--model', 'sonnet'], rule: 'command' })
    expect(parse.mock.calls.filter(([text]) => String(text).includes('"type":"assistant"'))).toEqual([])
    // Past 6 turns at another level, with the pick and its /effort record before them.
    expect(await readOnMode(linked(through(S1, 'Set model to `Sonnet 5.6`'), ...Array.from({ length: 6 }, () => turn('low')))))
      .toEqual({ args: ['--effort', 'low', '--model', 'sonnet'], rule: 'replies' })
    // No pick at all: no --model, so the launch's own word stays.
    expect(await readOnMode(linked(turn('high'), turn('high')))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('with no effort record, the newest turn\'s level, leaving out an ultrathink and a skill turn', async () => {
    expect(await read(S2)).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    expect(await read(linked(turn('high'), turn('max'), turn('high'), turn('max')))).toEqual({ args: ['--effort', 'max'], rule: 'replies' })
    expect(await read(linked(turn('high'), turn('medium'), turn('xhigh', { ultrathink: true }), turn('max', { skill: true }), turn('max', { skill: true }))))
      .toEqual({ args: ['--effort', 'medium'], rule: 'replies' })
  })

  it('a skill the model calls mid-turn leaves its turn in; only a typed skill command or an ultrathink leaves it out', async () => {
    // Harness's own agents call a skill (dial, superpowers) in most turns: 2.1.357 writes the same isMeta record for it.
    const midSkill = (level: string): Rec[] => {
      const [prompt, ...replies] = turn(level)
      const meta = SKILL.find((r) => r.isMeta === true)!
      return [prompt, { ...structuredClone(meta), uuid: fresh(), promptId: prompt.promptId }, ...replies]
    }
    expect(await read(linked(turn('high'), midSkill('xhigh')))).toEqual({ args: ['--effort', 'xhigh'], rule: 'replies' })
  })

  it('a turn runs at the level it began at: a skill of another level called in it changes only the replies after', async () => {
    const [prompt, first] = turn('high'), later = turn('max', { records: 3 }).slice(1)
    expect(await read(linked(turn('medium'), [prompt, first, ...later]))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('no record and no reply: null', async () => {
    expect(await read(through(UNKNOWN, 'Unknown option: off'))).toBeNull()
    expect(await read([PROMPT])).toBeNull()
    expect(await read('')).toBeNull()
  })

  it('a cleared conversation\'s new file before its first reply: null', async () => {
    expect(await read(through(CLEAR, 'Made-up prompt (c1).'))).toBeNull()
    // After it: the reply's level, and the /model after that reply.
    expect(await read(CLEAR)).toEqual({ args: ['--effort', 'max', '--model', 'sonnet'], rule: 'replies' })
  })

  it('two sessions on one home: each file answers its own level', async () => {
    expect(await read(S1)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    expect(await read(S2)).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('Cancelled and Unknown option are no record: it reads further back', async () => {
    // S2's newest record is a cancelled /effort.
    expect(await read(S2)).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    const unknown = through(UNKNOWN, 'Unknown option: off').filter((r) => r.type === 'user')
    expect(await read(linked(through(EFFORT, 'Set effort level to xhigh'), again(unknown))))
      .toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  it('ignores a prompt or tool result that holds the command\'s words', async () => {
    const words = MAX_TRIPLE.map(textOf)
    const pasted = { ...PROMPT, uuid: fresh(), promptId: fresh(), message: { ...PROMPT.message, content: words[2] } }
    const whole = { ...PROMPT, uuid: fresh(), promptId: fresh(), message: { ...PROMPT.message, content: words.join('\n') } }
    const result = EFFORT.find((r) => Array.isArray(r.message?.content) && r.message.content[0]?.type === 'tool_result')!
    const tool = { ...structuredClone(result), uuid: fresh(),
      message: { ...result.message, content: [{ ...result.message.content[0], content: [{ type: 'text', text: words.join('\n') }] }] } }
    expect(await read(linked(S2, [pasted]))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    expect(await read(linked(S2, [whole]))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    expect(await read(linked(S2, [tool]))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    // Linked as Claude Code links a command's output, but of another prompt.
    const other = linked(S2, again(MAX_TRIPLE, (r) => { if (textOf(r).startsWith('<local-command-stdout>')) r.promptId = fresh() }))
    expect(await read(other)).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('ignores a sidechain\'s records', async () => {
    const side = again(MAX_TRIPLE, (r) => { r.isSidechain = true })
    expect(await read(linked(S2, SUBAGENT, side))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('passes over a half-written last line', async () => {
    const half = JSON.stringify(again(MAX_TRIPLE)[2]).slice(0, -40)
    expect(await read(S1.map((r) => JSON.stringify(r)).join('\n') + '\n' + half)).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
    // And Windows' line ends.
    expect(await read(S1.map((r) => JSON.stringify(r)).join('\r\n') + '\r\n')).toEqual({ args: ['--effort', 'xhigh'], rule: 'command' })
  })

  it('answers nothing when the file was replaced or shrank under the walk', async () => {
    const ask = askOf(S1)
    const until = performance.now() + 10_000
    expect(await claudeRestartArgs(ask, until, async () => false)).toBeNull()
    expect(await claudeRestartArgs(ask, until, async () => { throw boundaryChanged() })).toBeNull()
    const other = join(dir!, 'other.jsonl')
    writeFileSync(other, S1.map((r) => JSON.stringify(r)).join('\n') + '\n')
    const replaced: typeof scanRecordsBackward = (path, ...rest) => { renameSync(other, path); return scanRecordsBackward(path, ...rest) }
    expect(await claudeRestartArgs(ask, until, replaced)).toBeNull()
    const shrunk: typeof scanRecordsBackward = (path, ...rest) => { truncateSync(path, 100); return scanRecordsBackward(path, ...rest) }
    expect(await claudeRestartArgs(askOf(S1), until, shrunk)).toBeNull()
    // A file not there, or not a file.
    expect(await claudeRestartArgs({ ...ask, transcriptPath: join(dir!, 'gone.jsonl') }, until)).toBeNull()
    expect(await claudeRestartArgs({ ...ask, transcriptPath: dir! }, until)).toBeNull()
  })

  it('reads only the newest 64 MiB: an /effort further back is not seen', async () => {
    const ask = askOf(S2)
    const MiB = 1024 * 1024, size = 100 * MiB
    truncateSync(ask.transcriptPath, size)
    const line = (r: Rec) => Buffer.from(JSON.stringify(r))
    const [caveat, command, output] = again(MAX_TRIPLE)
    output.parentUuid = command.uuid
    let walked: { end: number; max?: number } | undefined
    /** The newest turn is an ultrathink's, which says no level; the `/effort max` is [back] bytes from the end. */
    const walkWith = (back: number): typeof scanRecordsBackward => async (_path, end, visit, max) => {
      walked = { end, max }
      const records: Array<[Rec, number]> = [[REPLY, size - 100], [ULTRATHINK, size - 150], [PROMPT, size - 200], [output, size - back],
        [command, size - back - 10], [caveat, size - back - 20]]
      for (const [r, offset] of records) if (visit(line({ ...r, effort: r === REPLY ? 'low' : r.effort }), offset)) return true
      return true
    }
    expect(await claudeRestartArgs(ask, performance.now() + 10_000, walkWith(64 * MiB - 100))).toEqual({ args: ['--effort', 'max'], rule: 'command' })
    expect(await claudeRestartArgs(ask, performance.now() + 10_000, walkWith(64 * MiB + 10))).toBeNull()
    expect(walked).toEqual({ end: size, max: RECORD_BYTES })
  })

  it('passes over a record over 1 MiB unread', async () => {
    const big = again(MAX_TRIPLE, (r) => {
      if (textOf(r).startsWith('<local-command-stdout>')) r.message.content = r.message.content.replace('Maximum', 'x'.repeat(RECORD_BYTES))
    })
    expect(await read(linked(S2, big))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
  })

  it('stops at its time and answers null', async () => {
    expect(await claudeRestartArgs(askOf(S1), performance.now() - 1)).toBeNull()
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const walk: typeof scanRecordsBackward = async (path, end, visit, ...rest) =>
      scanRecordsBackward(path, end, (record, offset) => { now += 1_000; return visit(record, offset) }, ...rest)
    expect(await claudeRestartArgs(askOf(S1), 5_000, walk)).toBeNull()
  })

  it('holds its time and its bound over records over 1 MiB too, which it passes over unread', async () => {
    // Eight records over 1 MiB after the conversation: with its time up, the walk stops at the first.
    const big = `${JSON.stringify({ ...REPLY, isSidechain: true, message: { ...REPLY.message, content: 'x'.repeat(RECORD_BYTES) } })}\n`
    const ask = askOf(S2.map((r) => JSON.stringify(r)).join('\n') + '\n' + big.repeat(8))
    let passedOver = 0
    const walk: typeof scanRecordsBackward = (path, end, visit, max, passed, file) =>
      scanRecordsBackward(path, end, visit, max, (offset) => { passedOver++; return passed?.(offset) }, file)
    expect(await claudeRestartArgs(ask, performance.now() - 1, walk)).toBeNull()
    expect(passedOver).toBe(1)
    passedOver = 0
    expect(await claudeRestartArgs(ask, performance.now() + 10_000, walk)).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    expect(passedOver).toBe(8)
    // One that starts past READ_BYTES from the end stops the walk, nor is any older one met.
    const size = READ_BYTES + 4 * 1024 * 1024
    truncateSync(ask.transcriptPath, size)
    const offsets = [size - 2 * RECORD_BYTES, size - READ_BYTES - 10, size - READ_BYTES - 2 * RECORD_BYTES]
    let met = 0
    const over: typeof scanRecordsBackward = async (_path, _end, _visit, _max, passed) => {
      for (const offset of offsets) { met++; if (passed?.(offset) === true) return true }
      return true
    }
    expect(await claudeRestartArgs(ask, performance.now() + 10_000, over)).toBeNull()
    expect(met).toBe(2)
  })

  it('never parses an api-request-blob line', async () => {
    const parse = vi.spyOn(JSON, 'parse')
    expect(await read(EFFORT)).toEqual({ args: ['--effort', 'medium'], rule: 'replies' })
    const parsed = parse.mock.calls.map(([text]) => String(text))
    expect(parsed.length).toBeGreaterThan(0)
    expect(parsed.filter((text) => text.startsWith('{"type":"api-request'))).toEqual([])
  })

  it('never parses an api-request-blob line past 5 replies, though it holds a command\'s text', async () => {
    const blob = EFFORT.find((r) => r.type === 'api-request-blob' && JSON.stringify(r).includes('<command-name>/'))!
    const parse = vi.spyOn(JSON, 'parse')
    expect(await read(linked([blob], ...Array.from({ length: 6 }, () => turn('high'))))).toEqual({ args: ['--effort', 'high'], rule: 'replies' })
    const parsed = parse.mock.calls.map(([text]) => String(text))
    expect(parsed.filter((text) => text.startsWith('{"type":"api-request'))).toEqual([])
  })
})

describe.runIf(process.env.RUN_PERF === '1')('the walk\'s time, warm (#6038)', () => {
  /** A file of [bytes] from the kit's records with every command left out: no record, so the walk goes all the way. */
  const filler = (bytes: number): string => {
    const block = EFFORT.filter((r) => !textOf(r).startsWith('<')).map((r) => JSON.stringify(r)).join('\n') + '\n'
    return block.repeat(Math.ceil(bytes / Buffer.byteLength(block))).slice(0, bytes).replace(/[^\n]*$/, '')
  }
  const time = async (paths: string[]): Promise<number> => {
    const start = performance.now()
    await Promise.all(paths.map((path) => claudeRestartArgs({ sessionId: SID, transcriptPath: path, cliVersion: '2.1.357', launchMode: false }, performance.now() + 60_000)))
    return Math.round(performance.now() - start)
  }

  it('100 MB, 64 MiB, and four 64 MiB at once', async () => {
    dir = mkdtempSync(join(tmpdir(), 'claude-restart-perf-'))
    const small = join(dir, 'small.jsonl'), large = [0, 1, 2, 3].map((n) => join(dir!, `large-${n}.jsonl`))
    writeFileSync(small, filler(100_000_000))
    const big = filler(READ_BYTES)
    for (const path of large) writeFileSync(path, big)
    await time([small])
    const numbers = { '100 MB': await time([small]), '64 MiB': await time([large[0]]), 'four 64 MiB': await time(large) }
    console.log('restart read, warm, ms:', JSON.stringify(numbers))
  }, 300_000)
})
