/**
 * An X11 clipboard for a daemon under test (#6162): an `xclip` first on its PATH, which keeps what is copied in the test's
 * folder. As the real one does (lib/osClipboard.ts), a copy leaves a process behind that holds the clipboard, with the
 * tool's error pipe still open in it, until the next copy ends it, whosever that is. The stand-in engines read it at a
 * Ctrl+V (`pasteImage` in fakeEngine.mjs). No display is asked for and no real clipboard is touched.
 *
 * Linux alone, where the daemon calls `xclip`, and for its `flock`.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DaemonOptions, IsolatedDaemon } from './daemon.js'

/** What has a daemon take this computer for one with an X11 screen. The display is never opened. */
export const X11: DaemonOptions['env'] = { DISPLAY: ':0', WAYLAND_DISPLAY: undefined }

const script = (folder: string): string => `#!/bin/sh
cd '${folder}' || exit 1
for last do :; done
if [ "$last" = -o ]; then exec cat "copy.$(cat last)"; fi
exec 9>lock; flock 9
before=$(cat last) now=$((before + 1))
cat > "copy.$now"
# Open both ways, so that neither the one who holds the clipboard nor the one who ends that waits for the other to come.
mkfifo "end.$now"; exec 8<>"end.$now"
(exec 9>&-; read -r over <&8) </dev/null >/dev/null &
echo "$now" > last
[ "$before" = 0 ] || echo over 1<>"end.$before"
`

export class FakeClipboard {
  private constructor(private readonly folder: string, private readonly xclip: string) {}

  /** Puts it on [d]'s PATH, before [d] starts. */
  static on(d: IsolatedDaemon): FakeClipboard {
    const folder = join(d.root, 'clipboard'), xclip = join(d.binDir, 'xclip')
    mkdirSync(folder, { mode: 0o700 })
    writeFileSync(join(folder, 'last'), '0\n')
    writeFileSync(xclip, script(folder), { mode: 0o755 })
    return new FakeClipboard(folder, xclip)
  }

  /** Somebody at the computer copies [words], as any program there may. */
  copy(words: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const copying = spawn(this.xclip, ['-selection', 'clipboard', '-i'], { stdio: ['pipe', 'ignore', 'ignore'] })
      copying.on('error', reject).on('exit', (code) => code === 0 ? resolve() : reject(new Error(`xclip exited with ${code}`)))
      copying.stdin.end(words)
    })
  }

  /** Each copy so far, in order. */
  copies(): string[] {
    const numbers = readdirSync(this.folder).filter((name) => name.startsWith('copy.')).map((name) => Number(name.slice(5)))
    return numbers.sort((a, b) => a - b).map((number) => readFileSync(join(this.folder, `copy.${number}`), 'utf8'))
  }
}
