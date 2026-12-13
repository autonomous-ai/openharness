import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { composerState } from './composer.js'
import { paneModal, screen } from './screen.js'

/**
 * Claude Code's question dialog in its fullscreen renderer, which keeps no history: in a pane shorter than the dialog,
 * its top is gone (#4872). Real captures of 2.1.327, 2.1.337 and 2.1.339 against a stub of the Messages API
 * (__fixtures__/README.md), each at the tallest height among 12–20 rows that cuts its question line and at the shortest
 * that shows it. Cut or whole, a dialog holds every message, delivery and team turn: read as a prompt box, a person's
 * words were typed into it and their Enter picked an answer.
 */
const CACHE = 'Which cache should the session store use?'
const CACHES = 'Which caches should the session store try?'

/** Each fixture and its question as the reader takes it: '' where the question line is cut. */
const DIALOG_CAPTURES: Array<[string, string]> = [
  ['question-2opt-2.1.327-60x16.txt', ''], ['question-2opt-2.1.327-60x17.txt', CACHE],
  ['question-3opt-2.1.327-60x20.txt', ''], ['question-3opt-2.1.327-60x22.txt', CACHE],
  ['question-4opt-2.1.327-60x20.txt', ''], ['question-4opt-2.1.327-60x27.txt', CACHE],
  ['question-multi-2.1.327-60x20.txt', ''], ['question-multi-2.1.327-60x28.txt', CACHES],
  ['question-tabs-2.1.327-60x20.txt', ''], ['question-tabs-2.1.327-60x27.txt', CACHE],
  ['question-2opt-2.1.337-60x16.txt', ''], ['question-2opt-2.1.337-60x17.txt', CACHE],
  ['question-3opt-2.1.337-60x20.txt', ''], ['question-3opt-2.1.337-60x22.txt', CACHE],
  ['question-4opt-2.1.337-60x20.txt', ''], ['question-4opt-2.1.337-60x27.txt', CACHE],
  // The spec's named misread: at 80 × 20, 2.1.337 read as a ready prompt box under the dialog's last rows.
  ['question-4opt-2.1.337-80x20.txt', ''],
  ['question-multi-2.1.337-60x20.txt', ''], ['question-multi-2.1.337-60x28.txt', CACHES],
  ['question-tabs-2.1.337-60x20.txt', ''], ['question-tabs-2.1.337-60x27.txt', CACHE],
  // The bug's own result: words pasted into the cut dialog's free-text row (`❯ 5. please look at the logs first`).
  ['question-typed-2.1.337-60x12.txt', ''],
  ['question-2opt-2.1.339-60x12.txt', ''], ['question-2opt-2.1.339-60x13.txt', CACHE],
  ['question-3opt-2.1.339-60x16.txt', ''], ['question-3opt-2.1.339-60x19.txt', CACHE],
  ['question-4opt-2.1.339-60x20.txt', ''], ['question-4opt-2.1.339-60x24.txt', CACHE],
  ['question-multi-2.1.339-60x20.txt', ''], ['question-multi-2.1.339-60x26.txt', CACHES],
  ['question-tabs-2.1.339-60x20.txt', ''], ['question-tabs-2.1.339-60x24.txt', CACHE],
  ['question-huge-2.1.339-60x12.txt', ''],
]

const own = (name: string) => readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

describe('a Claude Code question dialog, cut or whole', () => {
  it('reads every question capture here', () => {
    expect(DIALOG_CAPTURES.map(([name]) => name).sort())
      .toEqual(readdirSync(new URL('./__fixtures__/', import.meta.url)).filter(name => name.startsWith('question-')).sort())
  })

  // Rows are not pinned here: 2.1.339 names its free-text row `Type something else`, which is not an option.
  it.each(DIALOG_CAPTURES)('reads %s as a question', (name, question) => {
    const capture = own(name)
    const read = screen.inspect(capture)
    const view = read.question?.kind === 'question' ? read.question : null
    expect({ composer: composerState(capture), modal: paneModal(capture), messageHold: read.messageHold, teamHold: read.teamHold,
      partial: !!view?.partial, question: view?.question ?? null })
      .toEqual({ composer: 'absent', modal: null, messageHold: 'question_open', teamHold: 'team_waiting_user',
        partial: question === '', question })
  })
})
