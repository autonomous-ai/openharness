/**
 * The daemon's own tmux calls, one of them held at a gate: what a test that stops the core between two steps of a swap
 * waits on, where a fixed time would stop it at whichever step the machine had reached. The tmux first on the daemon's
 * PATH is a script that hands every call to the real one; an armed call is held before the real tmux has it, or after it
 * did its work and before the daemon hears so. A held call whose daemon has gone ends without running: no tmux command of
 * a killed core arrives late. The daemon's own deadline on the call still runs (2 s to keep a pane, 5 s to respawn or make one).
 */
import { existsSync, mkdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { until, type IsolatedDaemon } from './daemon.js'

/** What the script looks for in a call: the swap's keep of its pane, asked right before the old engine is stopped, and
 *  its respawn; and a pane made for an agent, which a start that restores one waits for with its socket already open.
 *  The keep is one command run on the pane's own server (lib/tmuxBackend.ts `onServer`): its quoted words, then what
 *  another server says instead. A create and a respawn set the same option with more commands after it. */
const CALLS = { keepPane: `'remain-on-exit' 'on' display-message`, respawn: 'respawn-pane', createPane: 'new-session' } as const

export class TmuxGate {
  private constructor(private readonly folder: string) {}

  /** Before the daemon starts. */
  static install(d: IsolatedDaemon): TmuxGate {
    const folder = join(d.root, 'tmux-gate')
    mkdirSync(folder, { mode: 0o700 })
    // A list with variables comes on stdin (lib/tmuxBackend.ts `runScript`): read whole, looked at, and handed on.
    writeFileSync(join(d.binDir, 'tmux'), `#!/bin/sh
gate='${folder}' real='${readlinkSync(join(d.root, 'tools', 'tmux'))}'
said="$*" script=
if [ "$said" = 'source-file -' ] || [ "$said" = 'start-server ; source-file -' ]; then
  script="$gate/script.$$"
  cat > "$script"
  said=$(cat "$script")
fi
run() {
  if [ -z "$script" ]; then "$real" "$@"; else "$real" "$@" < "$script"; fi
  status=$?
  [ -z "$script" ] || rm -f "$script"
}
hold() {
  : > "$gate/waiting"
  while [ ! -e "$gate/release" ]; do
    kill -0 "$PPID" 2>/dev/null || exit 1
    sleep 0.02
  done
}
if [ -e "$gate/armed" ] && read -r when skip call < "$gate/armed"; then
  case "$said" in
    *"$call"*)
      if [ "$skip" -gt 0 ]; then echo "$when $((skip - 1)) $call" > "$gate/armed"
      elif mv "$gate/armed" "$gate/claimed" 2>/dev/null; then
        if [ "$when" = before ]; then hold; run "$@"; else run "$@"; hold; fi
        exit "$status"
      fi ;;
  esac
fi
if [ -z "$script" ]; then exec "$real" "$@"; fi
run "$@"
exit "$status"
`, { mode: 0o755 })
    return new TmuxGate(folder)
  }

  /** Holds the next such call, or the one after [skip] of them: `before` tmux has it, or `after` it did it. */
  arm(when: 'before' | 'after', call: keyof typeof CALLS, skip = 0): void {
    for (const name of ['waiting', 'release', 'claimed']) rmSync(join(this.folder, name), { force: true })
    writeFileSync(join(this.folder, 'armed'), `${when} ${skip} ${CALLS[call]}\n`)
  }

  /** Once a call is held. */
  async held(): Promise<void> {
    await until('the armed tmux call to be held', () => existsSync(join(this.folder, 'waiting')), 60_000, 5)
  }

  release(): void { writeFileSync(join(this.folder, 'release'), '') }
}
