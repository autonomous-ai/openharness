/**
 * Agent Messages' hook (docs/design/2026-10-10-agent-messages.md), as the daemon installs it: at an agent's tool
 * call, the messages waiting in its pane's inbox (messages/inbox.ts) become the model's context before its next
 * request (`hookSpecificOutput.additionalContext` after PostToolUse: Claude Code 2.1.296, Codex 0.162.1). No
 * keystroke reaches the pane, so a draft or a permission dialog is never touched, and a teammate's words never
 * arrive as the person's. Each message also leaves one line in the pane for the person (`systemMessage`, which
 * neither engine gives the model): Claude Code draws it as "PostToolUse:Bash says: ← lead: …", Codex as
 * "↳ Hook · ← lead: …". Without it a tab's agents traded messages while their panes showed nothing (owner,
 * 2026-10-12: "i don't see the messages in the panes").
 *
 * Its own command, apart from notify.mjs, which stays free of model-visible output (#684,
 * coreIsolation.spec.ts). The daemon writes the script itself, into the inbox root, rather than shipping a second
 * file beside cli.js that every installer and the updater would have to carry. The installed command is a shell
 * test that starts Node only when the pane's inbox folder exists, so a tool call with nothing waiting pays one
 * `sh`, never a Node start.
 *
 * The script claims each file by renaming it into `claimed/`: whatever claims a file first delivers it, so the
 * daemon typing it into an idle agent and this hook never both do. It prints nothing it did not claim, and always
 * ends with 0, by itself: an engine shows a failing hook's output to the model, which a message must never be. A Claude Code
 * sub-agent's tool call carries its own `agent_id`, and a Codex sub-agent's another session: neither takes the
 * agent's messages.
 */
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { managedNodePath } from '../../lib/nodeRuntime.js'
import { atomicWriteFile } from '../../lib/secureState.js'
import type { HookBlock } from './notifyHooks.js'

/** What marks the block as Agent Messages' own, whichever folder its command names. */
export const MESSAGES_HOOK_MARK = 'harness-agent-messages'

/** The script, written to `<root>/hook.mjs`. Plain Node, no dependency. */
export const MESSAGES_HOOK_SOURCE = `#!/usr/bin/env node
// Agent Messages' hook, written by the Harness daemon (cli/src/engines/kit/messagesHook.ts). Do not edit.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_ITEM = 64 * 1024
const MAX_INPUT = 1024 * 1024

function arg(name) {
  const at = process.argv.indexOf(name)
  return at >= 0 ? process.argv[at + 1] : undefined
}

/** The hook's input, as the engine wrote it: bounded, and read for a moment at most. */
function readInput() {
  return new Promise((resolve) => {
    let raw = ''
    const parsed = () => { try { return JSON.parse(raw) } catch { return {} } }
    // The hook ends by itself: input that never closes is let go of after the wait or past the cap, or it holds it open.
    const settle = (input) => { clearTimeout(timer); process.stdin.destroy(); resolve(input) }
    const timer = setTimeout(() => settle(parsed()), 1000)
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => { raw += chunk; if (raw.length > MAX_INPUT) settle({}) })
    process.stdin.on('end', () => settle(parsed()))
    process.stdin.on('error', () => settle({}))
  })
}

async function main() {
  const root = arg('--root')
  const pane = process.env.TMUX_PANE || ''
  if (!root || !/^%\\d{1,9}$/.test(pane)) return
  const number = pane.slice(1)
  const dir = join(root, 'inbox', number)
  const input = await readInput()
  // A Claude Code sub-agent's tool call carries its own agent_id: its context is not the agent's.
  if (input && typeof input === 'object' && input.agent_id) return
  const session = typeof input?.session_id === 'string' ? input.session_id : ''
  let names = []
  try { names = readdirSync(dir).filter((name) => /^[0-9a-z._-]{1,120}\\.json$/.test(name)).sort() } catch { return }
  const claimed = join(root, 'claimed')
  mkdirSync(claimed, { recursive: true, mode: 0o700 })
  const texts = []
  const notices = []
  for (const name of names) {
    const file = join(dir, name)
    let item
    try {
      if (statSync(file).size > MAX_ITEM) continue
      item = JSON.parse(readFileSync(file, 'utf8'))
    } catch { continue }
    if (!item || typeof item.text !== 'string' || !item.text) continue
    // Another conversation in this pane: a Codex sub-agent runs its hooks from its parent's pane.
    if (typeof item.session === 'string' && item.session && session && item.session !== session) continue
    try { renameSync(file, join(claimed, number + '-' + name)) } catch { continue }
    texts.push(item.text)
    if (typeof item.notice === 'string' && item.notice) notices.push(item.notice)
  }
  try { rmdirSync(dir) } catch { /* something still waits, or another hook emptied it */ }
  if (!texts.length) return
  const event = typeof input?.hook_event_name === 'string' ? input.hook_event_name : 'PostToolUse'
  // The person sees a line per message in the pane (systemMessage), the model reads them whole (additionalContext).
  const output = { ...(notices.length ? { systemMessage: notices.join('\\n') } : {}), hookSpecificOutput: { hookEventName: event, additionalContext: texts.join('\\n\\n') } }
  // A pipe is written asynchronously on macOS: end only once the engine has it all.
  await new Promise((resolve) => process.stdout.write(JSON.stringify(output), resolve))
}

// An engine that closed its end of the output: unheard, the error would crash the hook with a stack and code 1.
process.stdout.on('error', () => {})
// It ends by itself, never by process.exit, which can hang in Node (nodejs/node#54918; #5775: 24 of 120 runs hung
// with it, 0 of 120 ending by themselves; #5784).
main().catch(() => {}).finally(() => { process.exitCode = 0 })
`

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** The command an engine runs at each tool call: a shell test first, Node only when something waits. */
export function messagesCommand(root: string, node: string = managedNodePath()): string {
  const script = join(root, 'hook.mjs')
  return `p=${shellQuote(join(root, 'inbox'))}/"\${TMUX_PANE#%}"; [ -n "\${TMUX_PANE:-}" ] && [ -d "$p" ] || exit 0; `
    + `${shellQuote(node)} ${shellQuote(script)} --root ${shellQuote(root)}; exit 0 # ${MESSAGES_HOOK_MARK}`
}

/** The folder whose script [value] runs, where it is the complete literal command we publish; null for any other. */
export function messagesRoot(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64 * 1024 || value.includes('\0')) return null
  const words = value.match(/'(?:[^']|'\\'')*'/g)
  if (words?.length !== 4) return null
  const [inbox, node, script, root] = words.map(word => word.slice(1, -1).replace(/'\\''/g, "'"))
  if (![inbox, node, script, root].every(isAbsolute) || !/^(?:node|nodejs)(?:\.exe)?$/.test(basename(node))
    || inbox !== join(root, 'inbox') || script !== join(root, 'hook.mjs')) return null
  return value === messagesCommand(root, node) ? root : null
}

/** Only the complete literal command we publish is ours to replace or approve.
 * A marker in somebody else's script, or a shell suffix, grants no ownership. */
export function isMessagesCommand(value: unknown): boolean {
  return messagesRoot(value) !== null
}

/** Whether a block is Agent Messages' own. */
export function isMessagesBlock(block: HookBlock): boolean {
  return Array.isArray(block?.hooks) && block.hooks.some(hook => hook?.type === 'command' && isMessagesCommand(hook.command))
}

/** Whether the script at [root] is this release's, as writeMessagesHook writes it: a file of its own, opened without
 *  following a link, as a link runs whatever it comes to lead to; and without waiting on a pipe planted there. */
export function messagesHookWritten(root: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(join(root, 'hook.mjs'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    return fstatSync(fd).isFile() && readFileSync(fd, 'utf8') === MESSAGES_HOOK_SOURCE
  } catch { return false } finally { if (fd !== undefined) closeSync(fd) }
}

/** Write the script where the command runs it, when it is not already there as it should be: a link or another
 *  kind of file there is replaced whole, by the rename, and where it cannot be this throws, and the block is left out. */
export function writeMessagesHook(root: string): void {
  if (messagesHookWritten(root)) return
  mkdirSync(root, { recursive: true, mode: 0o700 })
  atomicWriteFile(join(root, 'hook.mjs'), MESSAGES_HOOK_SOURCE, 'cache', { mode: 0o700 })
}
