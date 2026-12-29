// What the fake engines run (fakeEngine.mjs): the model and the effort of an agent and of its subagents, from the home it is
// started in alone, so a test can tell from a resume whether all that decides them came with the conversation.
//
//   - The agent's: the command line's, else what its conversation ran last (Claude Code's transcript names the model, Codex's
//     rollout both), else the home's settings (Claude Code's `settings.json`: `model`, and the level of the model it runs,
//     `modelSettings.<model id>.effortLevel`; Codex's `config.toml`: `model`, `model_reasoning_effort`). Claude Code 2.1.357
//     takes its effort from the home alone, else `medium`: never from the conversation, and never from a top-level
//     `effortLevel`. Codex 0.172.0 and 0.180.0 take what the conversation ran only when the command line names no model,
//     provider or effort (#6038, the kit's runs on the stubs).
//   - A `!spawn`ed one's: in Claude Code the model it was asked for, else its definition's (`agents/<name>.md`: `model`,
//     `effort`), else the agent's; in Codex what its own rollout ran.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const textOf = (file) => existsSync(file) ? readFileSync(file, 'utf8') : ''
const recordsOf = (file) => textOf(file).split('\n').filter(Boolean).map((line) => JSON.parse(line))

/** The model id Claude Code runs for [model]: an alias is the fake's model of that family, as 2.1.357 resolves `sonnet` to
 *  `claude-sonnet-5-6` (its records and its `modelSettings` keys name the id, never the alias). */
export const claudeModelId = (model) => /^(fable|opus|sonnet|haiku)$/.test(model) ? `claude-${model}-5-5` : model

/** The model a reply records under the session's model setting [model]. `opusplan` runs Opus in plan mode and Sonnet
 *  outside it, and a reply names only the model its turn ran: no turn here is in plan mode, so Sonnet (#6038, the real
 *  2.1.357 resumed with no `--model` read Sonnet 5.6). */
export const claudeReplyModel = (model) => /^opusplan(\[1m\])?$/.test(model) ? claudeModelId('sonnet') : model

/** Claude Code's name for [model] in its `/model` line: `claude-sonnet-5-5` is `Sonnet 5.5`. */
export const claudeDisplay = (model) => {
  const family = /^claude-(fable|opus|sonnet|haiku)-(\d+)-(\d+)$/.exec(claudeModelId(model))
  return family ? `${family[1][0].toUpperCase()}${family[1].slice(1)} ${family[2]}.${family[3]}` : model
}

/** What [home]'s settings have an agent run, each undefined where they say nothing. Claude Code's effort is the level saved for
 *  the model it will run, [runs] (a resume's is its conversation's), else for the one the home names. */
export function settingsRun(engine, home, runs) {
  if (engine === 'claude') {
    const { model, modelSettings } = JSON.parse(textOf(join(home, 'settings.json')).replace(/^\uFEFF/, '') || '{}')
    const id = claudeModelId(runs ?? model)
    return { model, effort: id ? modelSettings?.[id]?.effortLevel : undefined }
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
    // The later of the last turn's context and the last settings change, a pick with no turn since. A turn's context names
    // its effort `effort` from 0.172.0, `reasoning_effort` before (#6038).
    const last = records.findLast((record) => record.type === 'turn_context' || record.payload?.type === 'thread_settings_applied')
    const ran = last?.type === 'turn_context' ? last.payload : last?.payload.thread_settings
    return { model: ran?.model, effort: ran?.effort ?? ran?.reasoning_effort }
  }
  // `<synthetic>`: a line Claude Code wrote itself, as a refusal. A subagent's records are never the agent's. Each reply says the
  // effort its turn ran at (2.1.357's top-level `effort`).
  const answered = (record) => record.type === 'assistant' && !record.isSidechain && record.message.model !== '<synthetic>'
  const last = records.findLast(answered)
  return { model: last?.message.model, effort: last?.effort }
}

/** Claude Code's definition of the subagent [name] in [home]: null when there is none. */
export function definitionOf(home, name) {
  const front = /^---\n([\s\S]*?)\n---/.exec(textOf(join(home, 'agents', `${name}.md`)))?.[1]
  if (front === undefined) return null
  const said = (key) => new RegExp(`^${key}:\\s*(\\S+)`, 'm').exec(front)?.[1]
  return { model: said('model'), effort: said('effort') }
}

/** Claude Code's skill [name] in [home] (`skills/<name>/SKILL.md`): its folder, its text and the effort its frontmatter names,
 *  as an agent's definition does. Null when there is none. */
export function skillOf(home, name) {
  const dir = join(home, 'skills', name), text = textOf(join(dir, 'SKILL.md'))
  if (!text) return null
  const [, front = '', body = text] = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text) ?? []
  return { dir, body, effort: /^effort:\s*(\S+)/m.exec(front)?.[1] }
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
