/** The native guard may replace only its own still-current shell, inside tmux. */
import { shellSingleQuote } from './shellQuote.js'
import type { PaneStart } from './terminalTypes.js'

export const NATIVE_LAUNCH_MARKER = 'HARNESS_NATIVE_LAUNCH_TOKEN'

const says = (words: string): string => `#{m:*${words}*,#{pane_start_command}}`

/** A waiting shell, whichever it is. An inline launch script mentions the held command before it ever runs it. */
export const WAITING_PANE_FORMAT = `#{&&:#{==:${says(`${NATIVE_LAUNCH_MARKER}=`)},0},${says('harness-held')}}`

/** The tmux format that is 1 for a pane started as [start]; null for a token that is none of ours, which goes into no format. */
export function paneStartFormat(start: PaneStart): string | null {
  if (start.token !== undefined && !/^[a-f0-9-]{36}$/.test(start.token)) return null
  if (start.is === 'launch') return says(`${NATIVE_LAUNCH_MARKER}=${start.token}`)
  return start.token === undefined ? WAITING_PANE_FORMAT : `#{&&:${WAITING_PANE_FORMAT},${says(start.token)}}`
}

/**
 * `paneStartFormat`'s predicate over a start command the caller already has (the pty host's `startCommand`):
 * a held shell's, under [token] where it has one, and not a native launch's. The pty host checks the same one itself
 * before a respawn (pty/src/panes.rs `held_by`).
 */
export function isHeldStartCommand(startCommand: string, token = 'harness-held'): boolean {
  return token !== '' && !startCommand.includes(`${NATIVE_LAUNCH_MARKER}=`) && startCommand.includes('harness-held') && startCommand.includes(token)
}

/** What tmux is asked before a pane is replaced, for `outputHold`: its version, which session shows each pane, and who is attached. */
export const OUTPUT_HOLD_ASKS: readonly string[] = ['display-message', '-p', 'tmux #{version}', ';', 'list-panes', '-a', '-F', '#{pane_id} #{session_id}',
  ';', 'list-clients', '-F', '#{client_control_mode} #{session_id} #{client_name}']

/**
 * What goes right before and right after the replace of [pane] in one `source-file` list, from [answer] (`OUTPUT_HOLD_ASKS`):
 * its output is held on each control client, so none has any of it on its way. From tmux 3.2 up to 3.7c the server ended
 * there, every agent with it: a replaced pane's output is thrown away, but not a control client's place in it (tmux's own
 * report 5498, mended in 3.8). Empty where there is no control client, and on a tmux without the fault.
 *
 * tmux runs the list without a turn of its loop between, so who has the pane open sees no hold. Each command has a line of its
 * own: one that fails, for a client gone since or a replace refused, stops no other, and there the output always goes on. The
 * hold is the client's own state in tmux: gone with it.
 *
 * A client whose session does not show the pane is held too, as it may have before the pane or the client moved, and is not
 * let go: it hears none of the pane as it is, and with a place in it again tmux would keep all the pane prints from then on.
 * Should such a client show the pane later, a terminal of ours lets go by itself (tmuxStream.ts); a person's own is told.
 *
 * Every replace of a pane goes through here. `nativePaneHold` runs this function's own text in a Node of its own, so it
 * names nothing outside itself, and no function inside.
 */
export const outputHold = (answer: string, pane: string): [before: string, after: string] => {
  const version = /^tmux \D*(\d+)\.(\d+)/m.exec(answer)
  const release = version ? Number(version[1]) * 1000 + Number(version[2]) : Infinity
  if (release < 3002 || release >= 3008) return ['', '']
  const shown = answer.split('\n').filter((line) => line.startsWith(`${pane} `)).map((line) => line.slice(pane.length + 1))
  const clients = [...answer.matchAll(/^1 (\$\d+) ([\w./-]+)$/gm)]
  return [
    clients.map(([, , name]) => `refresh-client -t '${name}' -A '${pane}:pause'\n`).join(''),
    clients.filter(([, session]) => shown.includes(session!)).map(([, , name]) => `refresh-client -t '${name}' -A '${pane}:continue'\n`).join(''),
  ]
}

export function nativePaneHold(token: string, tmuxBinary: string | null, heldCommand: string, node: string, owner: string): string {
  // This tag is captured by core, never read from a post-rc environment. Older
  // tmux keeps pane ownership in this prefix when a pane moves between windows.
  if (!/^[a-f0-9]{16}$/.test(owner)) throw new Error('Invalid native pane owner')
  const command = `/usr/bin/env HARNESS_DAEMON=${owner} ${heldCommand}`
  // Rc files can change TMUX and TMUX_PANE; neither grants authority. The target
  // must still contain this exact live shell PID and this launch's original nonce.
  // The predicate and respawn run together in the server. A timed-out client can
  // leave a queued command, which cannot replace a newer pane occupant.
  const publish = [
    'const [tmux,pane,pid,nonce,held]=process.argv.slice(1);',
    'if(/^%[0-9]+$/.test(pane)&&/^[0-9]+$/.test(pid)){',
    'const proof="#{&&:#{==:#{pane_id},"+pane+"},#{&&:#{==:#{pane_pid},"+pid+"},#{m:*"+nonce+"*,#{pane_start_command}}}}";',
    'const replace=["if-shell","-F","-t",pane,proof,"respawn-pane -k -t "+pane+" "+held];',
    'const run=(args,input)=>require("node:child_process").execFileSync(tmux,args,{timeout:2000,killSignal:"SIGKILL",encoding:"utf8",input,stdio:["pipe","pipe","ignore"]});',
    `try{const [before,after]=(${outputHold.toString()})(run(${JSON.stringify(OUTPUT_HOLD_ASKS)}),pane);`,
    // No client to hold: as it always was, on a tmux without `source-file -` too.
    'if(!before)run(replace);',
    `else run(["source-file","-"],before+replace.map(word=>"'"+word.replaceAll("'","'\\"'\\"'")+"'").join(" ")+"\\n"+after)`,
    '}catch{}}',
  ].join('')
  const transition = tmuxBinary ? `${shellSingleQuote(node)} -e ${shellSingleQuote(publish)} ${shellSingleQuote(tmuxBinary)} "${'${TMUX_PANE:-}'}" "$$" ${shellSingleQuote(`${NATIVE_LAUNCH_MARKER}=${token}`)} ${shellSingleQuote(command)}\n` : ''
  // A missing or stalled server still leaves an inert shell, never an engine.
  return transition + `exec ${command}`
}
