import { describe, expect, it } from 'vitest'
import { answersYesInApp, coreAnswer, coreReviewed, coreWords, dialCommandCard, dialForm, IN_APP, saysYesInApp } from './dialCommand.js'

// #6063: a dial's yes to a command too long for it is the app's, picked or spoken; its No is the dial's.
describe('saysYesInApp', () => {
  const questions = [{ key: 'k', q: 'Allow: x…', options: ['Yes (in the app)', 'No'], multi: false }]
  it.each<[string, Record<string, string[]>, string[] | undefined, boolean]>([
    ['a picked yes', { k: ['Yes (in the app)'] }, undefined, true],
    ['spoken words', { k: [] }, ['k'], true],
    ['its No', { k: ['No'] }, undefined, false],
    // Its firmware sends none of these; a dial that does is not answering the card it was shown.
    ['a yes in no row\'s words', { k: ['Yes'] }, undefined, true],
    ['an always in no row\'s words', { k: ['Yes, and always'] }, undefined, true],
  ])('%s', (_, selections, freeTextKeys, refused) => {
    expect(saysYesInApp({ questions, selections, freeTextKeys })).toBe(refused)
  })
  it.each<[string, string, boolean]>([
    ['a picked yes', 'Yes (in the app)', true],
    ['a yes in no row\'s words', 'Yes', true],
    ['an always in no row\'s words', 'Yes, and always', true],
    ['its No', 'No', false],
  ])('the dial\'s quick answer: %s', (_, label, refused) => {
    expect(answersYesInApp(questions, { k: label })).toBe(refused)
  })
  it('spoken words to any other question are its own', () => {
    expect(saysYesInApp({ questions: [{ key: 'k', q: 'Which?', options: ['a', 'b'], multi: false }], selections: { k: [] }, freeTextKeys: ['k'] })).toBe(false)
  })
})

// #6063: every field a dial keeps is 255 bytes at most (ui_habitat.c key, prompt and options [256]): what the core asked
// that is longer reaches the dial cut, and the dial's answer goes back to the core in the words the core asked, as its
// reviewed answer is checked against them. A dial that shows less than the whole command offers no yes, only No.
describe('dialCommandCard and the answer back', () => {
  const core = (command: string, options: string[]) => [{ key: `Approve Bash command: ${command}`, q: `Approve Bash command: ${command}`, options, multi: false, canText: false }]
  const permission = (command: string) => ({ dialog: 'Bash command', resolution: 'desktop', command, whole: true })
  // A pane 200 wide and 60 tall filled by one command, of plain, wide and four-byte letters.
  const filling = Array.from({ length: 52 }, (_, i) => `echo row-${i} ${'é世🙂x'.repeat(48)}`).join('\n')
  const codexRows = ['Yes, proceed (y)', `Yes, and don't ask again for commands that start with \`${filling.slice(0, 400)}\` (p)`, 'No, and tell Codex what to do differently (esc)']
  const bytes = (text: string) => Buffer.byteLength(text)
  let n = 0
  const ids = () => ({ agentId: 'a1', requestId: `q_${++n}` })

  it('a pane-filling command: every field fits, cut on whole letters, and no yes is the dial\'s', () => {
    const { agentId, requestId } = ids()
    const [asked] = dialCommandCard(agentId, requestId, core(filling, codexRows), permission(filling)) as ReturnType<typeof core>
    for (const field of [asked.key, asked.q, ...asked.options]) {
      expect(bytes(field)).toBeLessThanOrEqual(255)
      expect(field).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
    }
    expect(asked.q).toMatch(/^Allow: echo row-0 .*\u2026$/s)
    expect(asked.options.filter((label) => !label.endsWith(IN_APP))).toEqual(['No, and tell Codex what to do differently (esc)'])
  })

  it('its No by key goes back in the core\'s key and words', () => {
    const { agentId, requestId } = ids()
    const [asked] = dialCommandCard(agentId, requestId, core(filling, codexRows), permission(filling)) as ReturnType<typeof core>
    expect(coreAnswer(agentId, requestId, { [asked.key]: asked.options[2] })).toEqual({ [core(filling, codexRows)[0].key]: codexRows[2] })
  })

  it.each([['a short command', 'ls'], ['a pane-filling one', filling]])('%s: a reviewed No goes back as the core asked it', (_, command) => {
    const { agentId, requestId } = ids()
    const rows = ['Yes', 'No']
    const [asked] = dialCommandCard(agentId, requestId, core(command, rows), permission(command)) as ReturnType<typeof core>
    const answer = { agentId, requestId, questions: [asked], answers: { [asked.key]: 'No' }, selections: { [asked.key]: ['No'] } }
    const [question] = core(command, rows)
    expect(coreReviewed(answer)).toEqual({ agentId, requestId, questions: [question], answers: { [question.key]: 'No' }, selections: { [question.key]: ['No'] } })
  })

  it('a yes that is the app\'s goes back as the dial read it, which the core takes for no row of its own', () => {
    const { agentId, requestId } = ids()
    const [asked] = dialCommandCard(agentId, requestId, core(filling, ['Yes', 'No']), permission(filling)) as ReturnType<typeof core>
    expect(asked.options[0]).toBe(`Yes${IN_APP}`)
    expect(Object.values(coreAnswer(agentId, requestId, { [asked.key]: asked.options[0] }))).toEqual([`Yes${IN_APP}`])
    const reviewed = coreReviewed({ agentId, requestId, questions: [asked], answers: { [asked.key]: asked.options[0] }, selections: { [asked.key]: [asked.options[0]] } })
    expect(Object.values(reviewed.selections)).toEqual([[`Yes${IN_APP}`]])
  })

  // A command that fits with rows that don't: a row cut on the dial is not seen whole either, and two cut alike would read
  // as one.
  it('a cut approving row is the app\'s though the command fits, and two cut alike go back as neither', () => {
    const { agentId, requestId } = ids()
    const long = `Yes, and don't ask again for commands that start with \`${'x'.repeat(300)}`
    const rows = [`${long} one\` (p)`, `${long} two\` (p)`, 'No']
    const [asked] = dialCommandCard(agentId, requestId, core('ls', rows), permission('ls')) as ReturnType<typeof core>
    expect(asked.q).toBe('Allow: ls')
    expect(asked.options.map((label) => label.endsWith(IN_APP))).toEqual([true, true, false])
    for (const label of asked.options) expect(Buffer.byteLength(label)).toBeLessThanOrEqual(255)
    expect(asked.options[0]).toBe(asked.options[1])
    const reviewed = coreReviewed({ agentId, requestId, questions: [asked], answers: { [asked.key]: asked.options[1] }, selections: { [asked.key]: [asked.options[1]] } })
    expect(Object.values(reviewed.selections)).toEqual([[asked.options[1]]])
    expect(Object.values(coreAnswer(agentId, requestId, { [asked.key]: 'No' }))).toEqual(['No'])
  })

  // #6066: a round dial that says `questionLong` keeps 1,000 bytes of a question's words and scrolls them, the answers
  // after their end. Its card holds the command whole up to there, with its yes; any other dial's stays as #6063 cut it.
  describe('a dial that holds a long question', () => {
    const long = `git commit -m '${'é世🙂x'.repeat(88)}'`
    it('gets a command of up to 1,000 bytes whole, with its yes, while another dial\'s card stays cut', () => {
      const { agentId, requestId } = ids()
      expect(bytes(`Allow: ${long}`)).toBeGreaterThan(900)
      expect(bytes(`Allow: ${long}`)).toBeLessThanOrEqual(1000)
      const card = dialCommandCard(agentId, requestId, core(long, ['Yes', 'No']), permission(long)) as ReturnType<typeof core>
      expect(bytes(card[0].q)).toBeLessThanOrEqual(255)
      expect(card[0].options).toEqual([`Yes${IN_APP}`, 'No'])
      const [asked] = dialForm(agentId, requestId, card, true) as ReturnType<typeof core>
      expect(asked.q).toBe(`Allow: ${long}`)
      expect(asked.options).toEqual(['Yes', 'No'])
      // The dial sends its key back with every answer: it stays within the older field.
      expect(bytes(asked.key)).toBeLessThanOrEqual(255)
      // Either form, given to the other kind of dial, is that dial's own again: a dial beside it is filled from its inbox.
      expect(dialForm(agentId, requestId, [asked], false)).toEqual(card)
      expect(dialForm(agentId, requestId, card, false)).toEqual(card)
      expect(dialForm(agentId, requestId, [asked], true)).toEqual([asked])
    })

    it('its yes goes back as the core asked it, by key and reviewed, and its drawer row reads the core\'s words', () => {
      const { agentId, requestId } = ids()
      const [question] = core(long, ['Yes', 'No'])
      const [asked] = dialForm(agentId, requestId, dialCommandCard(agentId, requestId, [question], permission(long)), true) as ReturnType<typeof core>
      expect(coreAnswer(agentId, requestId, { [asked.key]: 'Yes' })).toEqual({ [question.key]: 'Yes' })
      const answer = { agentId, requestId, questions: [asked], answers: { [asked.key]: 'Yes' }, selections: { [asked.key]: ['Yes'] } }
      expect(saysYesInApp(answer)).toBe(false)
      expect(coreReviewed(answer)).toEqual({ agentId, requestId, questions: [question], answers: { [question.key]: 'Yes' }, selections: { [question.key]: ['Yes'] } })
      expect(coreWords(agentId, requestId, asked.q)).toBe(question.q)
    })

    it('a command past 1,000 bytes is cut for it too, and its yes is the app\'s', () => {
      const { agentId, requestId } = ids()
      const [asked] = dialForm(agentId, requestId, dialCommandCard(agentId, requestId, core(filling, ['Yes', 'No']), permission(filling)), true) as ReturnType<typeof core>
      expect(bytes(asked.q)).toBeLessThanOrEqual(1000)
      expect(bytes(asked.q)).toBeGreaterThan(990)
      expect(asked.q).toMatch(/^Allow: echo row-0 .*\u2026$/s)
      expect(asked.q).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
      expect(asked.options).toEqual([`Yes${IN_APP}`, 'No'])
    })

    it('a row past the dial\'s 255 bytes is still the app\'s: only the words grew', () => {
      const { agentId, requestId } = ids()
      const [asked] = dialForm(agentId, requestId, dialCommandCard(agentId, requestId, core(long, codexRows), permission(long)), true) as ReturnType<typeof core>
      expect(asked.options.map((label) => label.endsWith(IN_APP))).toEqual([false, true, false])
      for (const label of asked.options) expect(bytes(label)).toBeLessThanOrEqual(255)
    })

    it('anything that is not such a card goes as it came', () => {
      const other = [{ key: 'k', q: 'Which?', options: ['a'], multi: false }]
      expect(dialForm('a9', 'q_y', other, true)).toBe(other)
      expect(dialForm('a9', 'q_y', 'not a list', true)).toBe('not a list')
    })
  })

  // The cards' rule (#6063): a command the card is not sure it holds whole is said so, and its yes is the computer's.
  describe('a command the card is not sure is whole', () => {
    const unsure = (command: string) => ({ ...permission(command), whole: false })
    it.each([['a dial of 255 bytes', false], ['a dial that holds a long question', true]])('%s says so, and no yes is the dial\'s', (_, longDial) => {
      const { agentId, requestId } = ids()
      const question = { ...core('ls -la', ['Yes (answer on the computer)', 'No'])[0], q: 'Not the whole command: Approve Bash command: ls -la' }
      const [asked] = dialForm(agentId, requestId, dialCommandCard(agentId, requestId, [question], unsure('ls -la')), longDial) as ReturnType<typeof core>
      expect(asked.q).toBe('Not the whole command: ls -la')
      expect(asked.options).toEqual(['Yes (answer on the computer)', 'No'])
      expect(coreWords(agentId, requestId, asked.q)).toBe(question.q)
    })

    it('a row that approves and is not the computer\'s already is the app\'s', () => {
      const { agentId, requestId } = ids()
      const [asked] = dialCommandCard(agentId, requestId, core('ls', ['Yes', 'No']), unsure('ls')) as ReturnType<typeof core>
      expect(asked.options).toEqual([`Yes${IN_APP}`, 'No'])
      expect(answersYesInApp([asked], { [asked.key]: asked.options[0] })).toBe(true)
    })
  })

  it('an answer to anything else goes as it came', () => {
    const answer = { agentId: 'a9', requestId: 'q_x', questions: [{ key: 'k', q: 'Which?', options: ['a'], multi: false }], answers: { k: 'a' }, selections: { k: ['a'] } }
    expect(coreReviewed(answer)).toBe(answer)
    expect(coreAnswer('a9', 'q_x', { k: 'a' })).toEqual({ k: 'a' })
  })
})
