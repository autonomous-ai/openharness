/**
 * terminalMessage.e2e.ts on Windows, where a Terminal's shell is PowerShell in the pty host.
 * Windows only: the Linux and macOS e2e runs find this file and skip it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFailed } from 'vitest'
import { WebSocket } from 'ws'
import { openLocalWs } from '../src/lib/localTransport.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import { leavesQuestionsUnanswered, PlainTerminal, refusesAnAgentsMessage, severalLinesAreAPaste } from './harness/plainTerminal.js'
import { startWindowsDaemon } from './harness/windowsDaemon.js'

const ASK = `Add-Content answers 'asking'; $a = Read-Host 'Delete the old files? [Y/n]'; Add-Content answers "1=[$a]"; $b = Read-Host 'Really? [Y/n]'; Add-Content answers "2=[$b]"`

it.runIf(process.platform === 'win32')('a message to a Terminal under PowerShell is typed with one Enter, does what a paste by hand does, and is refused when meant for an agent that ended or once the shell has ended', async () => {
  const d = await startWindowsDaemon()
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-100).join('\n')}`) })
  try {
    const client = await LocalClient.over(openLocalWs(d.dataDir, d.port, (url, headers) => new WebSocket(url, { headers })), readFileSync(join(d.root, 'computer-id'), 'utf8').trim())
    const [asked, byHand, sent] = await Promise.all(['asked', 'by-hand', 'sent'].map((what) => PlainTerminal.open(client, join(d.root, 'work', what), /PS [A-Z]:\\/)))

    await leavesQuestionsUnanswered(asked, ASK)

    await refusesAnAgentsMessage(asked, (word) => `Add-Content ran-by '${word}'`)

    // PowerShell runs each line as it comes. None asks a question: whether the Enter or the next line answers one there
    // turns on which comes first.
    await severalLinesAreAPaste(byHand, sent, ['a', 'b', 'c'].map((line) => `Add-Content ran '${line}'`),
      () => byHand.lines('ran').includes('b'), ["Add-Content ran 'end'"])

    // Which words depends on whether the core has closed the row by then.
    expect((await asked.send('exit'))()).toEqual([['message_outcome', 'sent', undefined]])
    await until('the shell to end', () => client.frames.some((frame) => frame.type === 'terminal_closed'), 30_000)
    expect(await asked.refused('dir')).toMatch(/^(?:Not sent: this terminal has ended\. Open a new one|This harness is no longer available)\.$/)
    client.close()
  } finally {
    await d.close()
  }
}, 180_000)
