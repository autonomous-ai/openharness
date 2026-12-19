// What the fake engines run (fakeEngine.mjs): the model and the effort of an agent and of its subagents, from the home it is
// started in alone, so a test can tell from a resume whether all that decides them came with the conversation.
//
//   - The agent's: the command line's, else what its conversation ran last (Claude Code's transcript names the model, Codex's
//     rollout both), else the home's settings (Claude Code's `settings.json`: `model`, `effortLevel`; Codex's `config.toml`:
//     `model`, `model_reasoning_effort`).
//   - A `!spawn`ed one's: in Claude Code the model it was asked for, else its definition's (`agents/<name>.md`: `model`,
//     `effort`), else the agent's; in Codex what its own rollout ran.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const textOf = (file) => existsSync(file) ? readFileSync(file, 'utf8') : ''
const recordsOf = (file) => textOf(file).split('\n').filter(Boolean).map((line) => JSON.parse(line))

/** What [home]'s settings have an agent run, each undefined where they say nothing. */
export function settingsRun(engine, home) {
  if (engine === 'claude') {
    const { model, effortLevel } = JSON.parse(textOf(join(home, 'settings.json')).replace(/^\uFEFF/, '') || '{}')
    return { model, effort: effortLevel }
  }
  // The settings above the file's first table: a profile's are its own.
  const own = textOf(join(home, 'config.toml')).split(/^\[/m)[0]
  const said = (key) => new RegExp(`^${key}\\s*=\\s*"([^"]+)"`, 'm').exec(own)?.[1]
  return { model: said('model'), effort: said('model_reasoning_effort') }
}

/** What the conversation in [transcript] ran last. */
export function lastRun(engine, transcript) {
  const records = recordsOf(transcript)
  if (engine === 'codex') {
    const turn = records.findLast((record) => record.type === 'turn_context')?.payload
    return { model: turn?.model, effort: turn?.reasoning_effort }
  }
  // `<synthetic>`: a line Claude Code wrote itself, as a refusal.
  const answered = (record) => record.type === 'assistant' && record.message.model !== '<synthetic>'
  return { model: records.findLast(answered)?.message.model }
}

/** Claude Code's definition of the subagent [name] in [home]: null when there is none. */
export function definitionOf(home, name) {
  const front = /^---\n([\s\S]*?)\n---/.exec(textOf(join(home, 'agents', `${name}.md`)))?.[1]
  if (front === undefined) return null
  const said = (key) => new RegExp(`^${key}:\\s*(\\S+)`, 'm').exec(front)?.[1]
  return { model: said('model'), effort: said('effort') }
}

const subagentFile = (transcript, id, kind) => join(transcript.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.${kind}`)

/** Writes what Claude Code keeps of a subagent beside its lead's [transcript]: its conversation, and what it was started as. */
export function keepSubagent(transcript, id, records, meta) {
  mkdirSync(dirname(subagentFile(transcript, id, 'jsonl')), { recursive: true })
  writeFileSync(subagentFile(transcript, id, 'jsonl'), records.map((record) => `${JSON.stringify(record)}\n`).join(''))
  writeFileSync(subagentFile(transcript, id, 'meta.json'), JSON.stringify(meta))
}

/** The subagents Claude Code's [transcript] names, by what they were started as. */
function claudeSubagents(transcript) {
  const records = recordsOf(transcript)
  const calls = records.flatMap((record) => Array.isArray(record.message?.content) ? record.message.content : [])
    .filter((part) => part.type === 'tool_use' && part.name === 'Agent')
  return records.filter((record) => record.toolUseResult?.agentId).map((record) => ({
    id: record.toolUseResult.agentId,
    name: calls.find((call) => call.id === record.message.content[0].tool_use_id).input.description.replace('Count for ', ''),
  }))
}

/** The rollout of the thread [id] in [home], wherever under its sessions. */
function rolloutOf(home, id) {
  const sessions = join(home, 'sessions')
  const found = readdirSync(sessions, { recursive: true }).find((path) => path.endsWith(`-${id}.jsonl`))
  return found && join(sessions, found)
}

/** The lines a resume of [transcript] prints: what the agent runs, [main], and what each of its subagents does. One with no
 *  record in [home] says so. */
export function runLines(engine, home, transcript, main) {
  const runs = ({ model, effort }) => `runs ${model} · ${effort}`
  const line = (name, ran) => `subagent ${name} ${ran ? runs(ran) : 'has no record in this home'}`
  if (engine === 'codex') {
    const started = recordsOf(transcript).map((record) => record.payload?.item).filter((item) => item?.type === 'SubAgentActivity' && item.kind === 'started')
    return [runs(main), ...started.map((item) => {
      const rollout = rolloutOf(home, item.agent_thread_id)
      return line(basename(item.agent_path), rollout && lastRun('codex', rollout))
    })]
  }
  return [runs(main), ...claudeSubagents(transcript).map(({ id, name }) => {
    if (!['jsonl', 'meta.json'].every((kind) => existsSync(subagentFile(transcript, id, kind)))) return line(name, null)
    const meta = JSON.parse(readFileSync(subagentFile(transcript, id, 'meta.json'), 'utf8')), definition = definitionOf(home, meta.agentType)
    return line(name, { model: meta.model ?? definition?.model ?? main.model, effort: definition?.effort ?? main.effort })
  })]
}
