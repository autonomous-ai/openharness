/**
 * The restart read's checks (#6038): the worker's of what the core asks, and the core's of the words a worker answers,
 * which become argv. Only the flags and value shapes of each engine's table pass, each flag once.
 */
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLAUDE_EFFORTS } from '../claude/launch.js'
import { CODEX_EFFORTS } from '../codex/launch.js'
import { keptArgs, launchMode, restartAnswer, restartAsk } from './restartProtocol.js'

const SID = '7c6e2f10-6038-4000-8000-000000000001'
const at = (...parts: string[]) => resolve('/', 'projects', ...parts)
const claudeAsk = { sessionId: SID, transcriptPath: at('-work', `${SID}.jsonl`), cliVersion: '2.1.357', launchMode: false }
const codexAsk = { sessionId: SID, transcriptPath: at('sessions', '2026', '12', '23', `rollout-2026-12-23T00-00-00-${SID}.jsonl`), cliVersion: '0.180.0', launchMode: false }
const levels = (efforts: ReadonlySet<string>) => [...efforts].filter((effort) => effort !== 'auto')

describe('the worker checks a restart ask', () => {
  it('accepts an ask with the session\'s own file, and refuses another file, a relative path, a long id or an extra field', () => {
    for (const cliVersion of ['2.1.357', '0.1.0', '9999.9999.999999', null]) {
      expect(restartAsk('claude', { ...claudeAsk, cliVersion }), String(cliVersion)).toBe(true)
      expect(restartAsk('codex', { ...codexAsk, cliVersion }), String(cliVersion)).toBe(true)
    }
    expect(restartAsk('claude', { ...claudeAsk, launchMode: true })).toBe(true)
    for (const effort of ['low', 'ultracode', 'auto']) expect(restartAsk('claude', { ...claudeAsk, kept: { effort, at: 5 } }), effort).toBe(true)
    for (const kept of [null, {}, 'high', { effort: 'high' }, { effort: 'highest', at: 5 }, { effort: 'high', at: 0.5 }, { effort: 'high', at: 5, more: 1 }]) {
      expect(restartAsk('claude', { ...claudeAsk, kept }), JSON.stringify(kept)).toBe(false)
    }
    const refused: Array<[string, unknown]> = [
      // Another file: a subagent's, another session's, the other engine's name for the same session.
      ['claude', { ...claudeAsk, transcriptPath: at('-work', SID, 'subagents', 'agent-a1.jsonl') }],
      ['claude', { ...claudeAsk, transcriptPath: at('-work', `${SID.replace(/1$/, '2')}.jsonl`) }],
      ['claude', { ...claudeAsk, transcriptPath: codexAsk.transcriptPath }],
      ['claude', { ...claudeAsk, transcriptPath: at('-work', `x${SID}.jsonl`) }],
      ['codex', { ...codexAsk, transcriptPath: claudeAsk.transcriptPath }],
      ['codex', { ...codexAsk, transcriptPath: at('sessions', `rollout-2026-12-23T00-00-00-${SID}.json`) }],
      ['codex', { ...codexAsk, transcriptPath: at('sessions', `rollout-2026-12-23T00-00-00-x${SID}.jsonl`) }],
      // A path the worker would read relative to itself, too long, or with a NUL.
      ['claude', { ...claudeAsk, transcriptPath: `-work/${SID}.jsonl` }],
      ['claude', { ...claudeAsk, transcriptPath: at('é'.repeat(2100), `${SID}.jsonl`) }],
      ['claude', { ...claudeAsk, transcriptPath: at('-work\0', `${SID}.jsonl`) }],
      ['claude', { ...claudeAsk, transcriptPath: 42 }],
      // An id that is empty, long, holds a NUL or a folder, or is no string.
      ['claude', { ...claudeAsk, sessionId: '', transcriptPath: at('-work', '.jsonl') }],
      ['claude', { ...claudeAsk, sessionId: 'a'.repeat(201), transcriptPath: at('-work', `${'a'.repeat(201)}.jsonl`) }],
      ['claude', { ...claudeAsk, sessionId: `${SID}\0`, transcriptPath: at('-work', `${SID}\0.jsonl`) }],
      ['claude', { ...claudeAsk, sessionId: `-work/${SID}`, transcriptPath: at('-work', `${SID}.jsonl`) }],
      ['codex', { ...codexAsk, sessionId: 7 }],
      // A version of another shape.
      ...['2.1', 'v2.1.357', '2.1.357-beta', '12345.1.1', '1.1.1234567', ''].map((cliVersion) => ['claude', { ...claudeAsk, cliVersion }] as [string, unknown]),
      ['claude', { ...claudeAsk, cliVersion: 2 }],
      // Whether the launch is on a mode: a boolean, and there.
      ['claude', { ...claudeAsk, launchMode: 'yes' }],
      ['claude', { sessionId: SID, transcriptPath: claudeAsk.transcriptPath, cliVersion: null }],
      // An extra field, a missing one, no record, or an engine with no restart read.
      ['claude', { ...claudeAsk, codexHome: at('codex') }],
      ['claude', { sessionId: SID, transcriptPath: claudeAsk.transcriptPath }],
      ['claude', { sessionId: SID, transcriptPath: claudeAsk.transcriptPath, version: '2.1.357' }],
      ['claude', null], ['claude', [SID, claudeAsk.transcriptPath, null]], ['claude', 'ask'],
      ['amp', claudeAsk], ['constructor', claudeAsk], ['__proto__', claudeAsk],
    ]
    for (const [engine, ask] of refused) expect(restartAsk(engine, ask), `${engine} ${JSON.stringify(ask)}`).toBe(false)
  })
})

describe('the core checks a restart answer', () => {
  it('accepts Claude Code\'s --effort and --model and Codex\'s -m and model_reasoning_effort answers', () => {
    expect(levels(CLAUDE_EFFORTS)).toEqual(expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']))
    for (const effort of levels(CLAUDE_EFFORTS)) {
      for (const rule of ['command', 'auto', 'replies', 'kept'] as const) {
        expect(restartAnswer('claude', { args: ['--effort', effort], rule }), `${effort} ${rule}`).toBe(true)
      }
      expect(restartAnswer('claude', { args: ['--effort', effort, '--model', 'claude-opus-5[1m]'], rule: 'command' })).toBe(true)
      expect(restartAnswer('claude', { args: ['--model', 'sonnet', '--effort', effort], rule: 'command' })).toBe(true)
    }
    expect(restartAnswer('claude', { args: ['--model', 'claude-sonnet-5-6'], rule: 'command' })).toBe(true)
    // `/effort auto` with no reply since: the file decided, and no effort is passed (the model alone, or nothing).
    expect(restartAnswer('claude', { args: [], rule: 'auto' })).toBe(true)
    expect(restartAnswer('claude', { args: ['--model', 'opus'], rule: 'auto' })).toBe(true)

    expect(levels(CODEX_EFFORTS)).toEqual(expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']))
    for (const effort of levels(CODEX_EFFORTS)) {
      expect(restartAnswer('codex', { args: ['-m', 'gpt-5.6-codex', '-c', `model_reasoning_effort="${effort}"`], rule: 'thread' }), effort).toBe(true)
      expect(restartAnswer('codex', { args: ['-c', `model_reasoning_effort="${effort}"`, '-m', 'gpt-5.6'], rule: 'thread' }), effort).toBe(true)
    }
    // A thread on the model's own default effort: the model alone.
    expect(restartAnswer('codex', { args: ['-m', 'gpt-5.6-codex'], rule: 'thread' })).toBe(true)
    // A last reply on a proxy's own id, which Claude Code would resume on: the launch's own model stays.
    expect(restartAnswer('claude', { args: ['--effort', 'high'], rule: 'replies', keepModel: true })).toBe(true)
    expect(restartAnswer('claude', { args: [], rule: 'auto', keepModel: true })).toBe(true)
    // Null is no answer, on every engine: the launch stays as built.
    for (const engine of ['claude', 'codex', 'amp']) expect(restartAnswer(engine, null), engine).toBe(true)
  })

  it('refuses any other flag, a flag twice, a value of another shape, auto, or a Codex answer with no -m', () => {
    const refused: Array<[string, unknown]> = [
      // Any other flag, on its own or beside a good pair.
      ['claude', { args: ['--permission-mode', 'auto'], rule: 'command' }],
      ['claude', { args: ['--effort', 'max', '--dangerously-skip-permissions', 'x'], rule: 'command' }],
      ['claude', { args: ['-m', 'opus'], rule: 'command' }],
      ['claude', { args: ['--model=opus'], rule: 'command' }],
      ['claude', { args: ['constructor', 'x'], rule: 'command' }],
      ['claude', { args: ['__proto__', 'x'], rule: 'command' }],
      ['codex', { args: ['-m', 'gpt-5.6', '--model', 'gpt-5.6'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '--effort', 'high'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_provider="other"'], rule: 'thread' }],
      // A flag twice.
      ['claude', { args: ['--effort', 'max', '--effort', 'max'], rule: 'command' }],
      ['claude', { args: ['--model', 'opus', '--effort', 'max', '--model', 'opus'], rule: 'command' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-m', 'gpt-5.6'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="high"', '-c', 'model_reasoning_effort="high"'], rule: 'thread' }],
      // A value of another shape: a flag, a space, too long, a word the engine doesn't take, another engine's word, auto.
      ['claude', { args: ['--model', '--dangerously-skip-permissions'], rule: 'command' }],
      ['claude', { args: ['--model', 'opus; rm'], rule: 'command' }],
      ['claude', { args: ['--model', 'a'.repeat(65)], rule: 'command' }],
      ['claude', { args: ['--model', ''], rule: 'command' }],
      ['claude', { args: ['--effort', 'HIGH'], rule: 'command' }],
      ['claude', { args: ['--effort', 'ultra'], rule: 'command' }],
      ['claude', { args: ['--effort', 'none'], rule: 'command' }],
      ['claude', { args: ['--effort', 'auto'], rule: 'auto' }],
      ['claude', { args: ['--effort', 'constructor'], rule: 'command' }],
      ['codex', { args: ['-m', ' gpt-5.6'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="auto"'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="ultracode"'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort=high'], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="high" '], rule: 'thread' }],
      ['codex', { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="high",x=1'], rule: 'thread' }],
      // A Codex answer with no -m, empty words outside auto, and an odd word or a word that is no string.
      ['codex', { args: ['-c', 'model_reasoning_effort="high"'], rule: 'thread' }],
      ['codex', { args: [], rule: 'auto' }],
      ['claude', { args: [], rule: 'command' }],
      ['claude', { args: [], rule: 'replies' }],
      ['claude', { args: ['--effort'], rule: 'command' }],
      ['claude', { args: ['--effort', 'max', '--model'], rule: 'command' }],
      ['claude', { args: ['--effort', 7], rule: 'command' }],
      ['claude', { args: [7, 'max'], rule: 'command' }],
      ['claude', { args: [undefined, 'max'], rule: 'command' }],
      // No rule of the four, a field more or less, no record, or an engine with no table.
      ['claude', { args: ['--effort', 'max'], rule: 'other' }],
      ['claude', { args: ['--effort', 'max'] }],
      ['claude', { args: ['--effort', 'max'], rule: 'command', extra: 1 }],
      ['claude', { args: '--effort max', rule: 'command' }],
      // keepModel is true or not there.
      ...[false, 'true', 1, null].map((keepModel) => ['claude', { args: ['--effort', 'max'], rule: 'command', keepModel }] as [string, unknown]),
      ['claude', { args: ['--effort', 'max'], rule: 'command', keepModel: true, extra: 1 }],
      ['claude', { args: ['--effort', 'max'], keepModel: true }],
      ['claude', { rule: 'command', other: [] }],
      ['claude', undefined], ['claude', []], ['claude', '--effort max'],
      ['amp', { args: ['--effort', 'max'], rule: 'command' }],
      ['constructor', { args: ['--effort', 'max'], rule: 'command' }],
    ]
    for (const [engine, answer] of refused) expect(restartAnswer(engine, answer), `${engine} ${JSON.stringify(answer)}`).toBe(false)
  })
})

describe('the kept launch words', () => {
  it('keptArgs replaces the engine\'s model and effort pairs and leaves every other word', () => {
    const claude = ['--permission-mode', 'auto', '--model', 'opus', '--append-system-prompt', 'Read it.', '--effort', 'high', '--model=x', '--effort']
    expect(keptArgs('claude', claude, { args: ['--effort', 'max', '--model', 'sonnet'], rule: 'command' }))
      .toEqual(['--permission-mode', 'auto', '--append-system-prompt', 'Read it.', '--model=x', '--effort', '--effort', 'max', '--model', 'sonnet'])
    expect(keptArgs('claude', ['--model', 'opus', '--model', 'sonnet'], { args: ['--effort', 'max'], rule: 'replies' })).toEqual(['--effort', 'max'])
    const codex = ['-c', 'model_provider="lab"', '-m', 'gpt-5.5', '--approve-for-me', '-c', 'model_reasoning_effort="low"',
      '-c', ' model_reasoning_effort = "low"', '-c', 'shell_environment_policy.set.A="b"', '--model=x']
    expect(keptArgs('codex', codex, { args: ['-m', 'gpt-5.6', '-c', 'model_reasoning_effort="xhigh"'], rule: 'thread' }))
      .toEqual(['-c', 'model_provider="lab"', '--approve-for-me', '-c', 'shell_environment_policy.set.A="b"', '--model=x',
        '-m', 'gpt-5.6', '-c', 'model_reasoning_effort="xhigh"'])
    // A Codex thread on its model's default effort drops the launch's effort too: the answer wins whole.
    expect(keptArgs('codex', codex, { args: ['-m', 'gpt-5.6'], rule: 'thread' }))
      .toEqual(['-c', 'model_provider="lab"', '--approve-for-me', '-c', 'shell_environment_policy.set.A="b"', '--model=x', '-m', 'gpt-5.6'])
    // One engine's flags are another's words: Claude Code's -c and Codex's --effort stay.
    expect(keptArgs('claude', ['-m', 'x', '-c', 'model_reasoning_effort="low"'], { args: ['--effort', 'max'], rule: 'command' }))
      .toEqual(['-m', 'x', '-c', 'model_reasoning_effort="low"', '--effort', 'max'])
    expect(keptArgs('codex', ['--effort', 'max', '--model', 'opus'], { args: ['-m', 'gpt-5.6'], rule: 'thread' }))
      .toEqual(['--effort', 'max', '--model', 'opus', '-m', 'gpt-5.6'])
  })

  it('keptArgs with an answer that holds no words drops the launch\'s model and effort and adds none', () => {
    // `/effort auto` with no reply since: the file decided the model's default, so it wins whole over launchModel.
    expect(keptArgs('claude', ['--model', 'opus', '--permission-mode', 'auto', '--effort', 'max'], { args: [], rule: 'auto' }))
      .toEqual(['--permission-mode', 'auto'])
  })

  it('keptArgs keeps a launch\'s Claude Code mode, which no reply records, until the answer names a model', () => {
    // 2.1.357 runs another model in plan mode under these three settings, and a reply names only the model its turn ran.
    for (const mode of ['opusplan', 'opusplan[1m]', 'haiku']) {
      expect(keptArgs('claude', ['--model', mode, '--effort', 'low', '--permission-mode', 'auto'], { args: ['--effort', 'max'], rule: 'replies' }), mode)
        .toEqual(['--model', mode, '--permission-mode', 'auto', '--effort', 'max'])
      expect(keptArgs('claude', ['--model', mode], { args: [], rule: 'auto' }), mode).toEqual(['--model', mode])
      // A pick in the file since: its model.
      expect(keptArgs('claude', ['--model', mode, '--effort', 'low'], { args: ['--effort', 'max', '--model', 'sonnet'], rule: 'command' }), mode)
        .toEqual(['--effort', 'max', '--model', 'sonnet'])
    }
    // Any other model a reply records, aliases among them: the answer wins whole, as before.
    for (const model of ['opus', 'sonnet', 'sonnet[1m]', 'best', 'claude-haiku-5-5', 'OpusPlan']) {
      expect(keptArgs('claude', ['--model', model], { args: ['--effort', 'max'], rule: 'replies' }), model).toEqual(['--effort', 'max'])
    }
    // Codex has no such setting: its answer always names the model.
    expect(keptArgs('codex', ['-m', 'opusplan'], { args: ['-m', 'gpt-5.6'], rule: 'thread' })).toEqual(['-m', 'gpt-5.6'])
  })

  it('keptArgs keeps a launch\'s --model when the answer says its last reply ran a proxy\'s own id, and names no model', () => {
    for (const model of ['opus', 'claude-opus-4-6', 'opusplan']) {
      expect(keptArgs('claude', ['--model', model, '--effort', 'low', '--permission-mode', 'auto'], { args: ['--effort', 'max'], rule: 'replies', keepModel: true }), model)
        .toEqual(['--model', model, '--permission-mode', 'auto', '--effort', 'max'])
      expect(keptArgs('claude', ['--model', model, '--effort', 'low'], { args: [], rule: 'auto', keepModel: true }), model).toEqual(['--model', model])
    }
    // A model the answer names wins all the same.
    expect(keptArgs('claude', ['--model', 'opus'], { args: ['--model', 'sonnet'], rule: 'command', keepModel: true })).toEqual(['--model', 'sonnet'])
    // Codex's answer always names its model.
    expect(keptArgs('codex', ['-m', 'gpt-5.5'], { args: ['-m', 'gpt-5.6'], rule: 'thread', keepModel: true })).toEqual(['-m', 'gpt-5.6'])
  })

  it('launchMode: whether a launch names such a setting, which the ask tells the reader', () => {
    expect(launchMode('claude', ['--permission-mode', 'auto', '--model', 'opusplan[1m]', '--effort', 'high'])).toBe(true)
    expect(launchMode('claude', ['--model', 'haiku'])).toBe(true)
    // Only a whole pair: a word after another flag, or a flag with no value, is none.
    for (const args of [['--model', 'opus'], ['--append-system-prompt', 'opusplan'], ['--model'], []]) expect(launchMode('claude', args), args.join(' ')).toBe(false)
    expect(launchMode('codex', ['-m', 'opusplan'])).toBe(false)
    expect(launchMode('amp', ['--model', 'opusplan'])).toBe(false)
  })

  it('keptArgs with no answer gives the words as they are', () => {
    const words = ['--model', 'opus', '--effort', 'max', '--permission-mode', 'auto']
    const kept = keptArgs('claude', words, null)
    expect(kept).toEqual(words)
    expect(kept).not.toBe(words)
    expect(keptArgs('codex', ['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="low"'], null)).toEqual(['-m', 'gpt-5.5', '-c', 'model_reasoning_effort="low"'])
    // An engine with no table keeps its words whatever it is handed.
    expect(keptArgs('amp', ['--model', 'x'], { args: ['--effort', 'max'], rule: 'command' })).toEqual(['--model', 'x'])
  })
})
