/**
 * A person's message to a plain Terminal (#6067), in the real shells: typed as a paste and one Enter. Harness used to
 * refuse it, looking for an engine there; let through, its retries pressed two more Enters, which answered a running
 * command's questions with an empty line. PowerShell is terminalMessageWindows.e2e.ts.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { leavesQuestionsUnanswered, PlainTerminal, refusesAnAgentsMessage, severalLinesAreAPaste } from './harness/plainTerminal.js'

const ASK = `echo asking >> answers
printf "Delete the old files? [Y/n] "; read a; echo "1=[$a]" >> answers
printf "Really? [Y/n] "; read b; echo "2=[$b]" >> answers
`

describe.skipIf(process.platform === 'win32').each(['/bin/zsh', '/bin/bash'])('a message to a Terminal under %s', (shell) => {
  let daemon: IsolatedDaemon | undefined
  afterEach(async () => { await daemon?.close(); daemon = undefined })

  it.skipIf(!existsSync(shell))('is typed with one Enter, does what a paste by hand does, and is refused when meant for an agent that ended or once the shell has', async () => {
    const d = daemon = await IsolatedDaemon.create({ env: { SHELL: shell } })
    onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-100).join('\n')}`) })
    await d.start()
    const client = await LocalClient.connect(d)
    const name = basename(shell), folder = (what: string) => join(d.projectsDir, `${name}-${what}`)
    const [asked, byHand, sent] = await Promise.all(['asked', 'by-hand', 'sent'].map((what) => PlainTerminal.open(client, folder(what), /[%$#] ?\s*$/)))

    writeFileSync(join(folder('asked'), 'ask.sh'), ASK)
    await leavesQuestionsUnanswered(asked, 'sh ask.sh')

    const last = 'echo b >> ran'
    await severalLinesAreAPaste(byHand, sent, ['echo a >> ran', 'read q; echo "q=[$q]" >> ran', last],
      () => byHand.shown().includes(last), ['typed after', 'echo end >> ran'])

    await refusesAnAgentsMessage(asked, (word) => `echo ${word} >> ran-by`)

    // Its pane is kept as its shell ends, so the row is still there to ask: one that is closed has words of its own.
    const { tmuxPane } = (await client.request('agents_list', {})).agents.find(({ id }: { id: string }) => id === asked.id)
    await d.tmux.run('set-option', '-p', '-t', tmuxPane, 'remain-on-exit', 'on')
    expect((await asked.send('exit'))()).toEqual([['message_outcome', 'sent', undefined]])
    await until('the shell to end', async () => await d.tmux.run('display-message', '-p', '-t', tmuxPane, '#{pane_dead}') === '1')
    expect(await asked.refused('ls')).toBe('Not sent: this terminal has ended. Open a new one.')
    client.close()
  })
})
