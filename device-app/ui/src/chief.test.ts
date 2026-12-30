import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { ChiefAnswer, ChiefAsk, Models, Shown, Tested } from './api'
import { startChief } from './chief'

// Made-up values only.
const URL = 'https://models.example'
const MODEL = 'their-talk'
const KEY = 'sk-made-up-0123'

const HARNESS: Shown = { own: false }
const ALL_HARNESS: Models = { talk: HARNESS, ideas: HARNESS, think: HARNESS }
const SAVED: Shown = { own: true, url: URL, model: MODEL, key: true }

let root: HTMLElement
let ask: Mock<(ask: ChiefAsk) => Promise<ChiefAnswer>>

/** Answers each ask with the next of these, in order; a read past them answers `models`. */
function answering(models: ChiefAnswer, ...rest: ChiefAnswer[]): void {
  ask.mockImplementation(async (asked) => (rest.length > 0 && asked.verb !== 'read' ? rest.shift()! : models))
}

async function open(models: ChiefAnswer, ...rest: ChiefAnswer[]): Promise<void> {
  answering(models, ...rest)
  await startChief(root, ask)
}

const text = () => root.textContent ?? ''
const row = (mind: string) => root.querySelector<HTMLElement>(`[data-mind="${mind}"]`)!
/** The text a person sees: none inside what is hidden. */
const seen = (node: Node): string =>
  node instanceof HTMLElement && node.hidden
    ? ''
    : node.nodeType === Node.TEXT_NODE
      ? (node.textContent ?? '')
      : [...node.childNodes].map(seen).join('')
const input = (mind: string, name: string) => row(mind).querySelector<HTMLInputElement>(`input[name="${name}"]`)!
const button = (mind: string, label: string) =>
  [...row(mind).querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label && !b.hidden)
const shownButtons = (mind: string) =>
  [...row(mind).querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden).map((b) => b.textContent)
const choose = (mind: string, choice: 'harness' | 'own') => {
  const radio = row(mind).querySelector<HTMLInputElement>(`input[type="radio"][value="${choice}"]`)!
  radio.checked = true
  radio.dispatchEvent(new Event('change', { bubbles: true }))
}
const type = (mind: string, name: string, value: string) => {
  const field = input(mind, name)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
}
const said = (mind: string) => row(mind).querySelector('.result')?.textContent ?? ''
// A row waits on its ask with aria-busy.
const settled = () => vi.waitFor(() => expect(root.querySelector('[aria-busy="true"]')).toBeNull())

async function click(mind: string, label: string): Promise<void> {
  const found = button(mind, label)
  if (!found) throw new Error(`no ${label}: ${shownButtons(mind).join(', ')}`)
  found.click()
  await settled()
}

describe('chief models', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>'
    root = document.getElementById('app')!
    ask = vi.fn<(ask: ChiefAsk) => Promise<ChiefAnswer>>()
  })

  // An update restarts the app: it waits while this holds what is typed, or an ask runs, and goes once it is empty again.
  it('tells the app while it holds what is typed or an ask runs, and when it is empty again', async () => {
    const held: boolean[] = []
    answering(ALL_HARNESS, { test: 'passed' }, { test: 'passed', saved: true })
    await startChief(root, ask, (is) => { held.push(is) })
    expect(held).toEqual([])
    choose('talk', 'own')
    type('talk', 'url', URL)
    type('talk', 'model', MODEL)
    type('talk', 'key', KEY)
    await click('talk', 'Test')
    await click('talk', 'Save')
    await vi.waitFor(() => expect(held).toEqual([true, false]))
  })

  it('signed out meanwhile, a test shows nothing, as opening does, and holds nothing', async () => {
    const held: boolean[] = []
    answering(ALL_HARNESS, { error: 'signed out' })
    await startChief(root, ask, (is) => { held.push(is) })
    choose('talk', 'own')
    type('talk', 'url', URL)
    type('talk', 'model', MODEL)
    type('talk', 'key', KEY)
    button('talk', 'Test')!.click()
    await vi.waitFor(() => expect(text()).toBe(''))
    expect(held).toEqual([true, false])
  })

  it('reads the state as it opens, and says every word', async () => {
    await open(ALL_HARNESS)
    expect(ask).toHaveBeenCalledWith({ verb: 'read' })
    expect(root.querySelector('h1')?.textContent).toBe('Chief models')
    for (const words of [
      'Choose a model for each task. Your choices apply to all your computers.',
      "If your model fails, that task pauses. Chief won't switch to a Harness model.",
      'Your API key syncs across your computers and goes to the model address you enter.',
      "Harness still handles speech. Its servers use parts of your conversations, agent messages and choices to check what you meant and flag actions you can’t undo.",
      'Deepgram (speech recognition)',
      'ElevenLabs (voice)',
    ]) {
      expect(text()).toContain(words)
    }
    const rows: [string, string, string][] = [
      ['talk', 'Talk', 'Answers your questions'],
      ['ideas', 'Ideas', 'Suggests what to try next'],
      ['think', 'Think', 'Finds what needs your attention in agent conversations'],
    ]
    for (const [mind, name, line] of rows) {
      expect(seen(row(mind))).toContain(name)
      expect(seen(row(mind))).toContain(line)
      const harness = row(mind).querySelector<HTMLInputElement>('input[value="harness"]')!
      expect(harness.checked).toBe(true)
      expect(harness.closest('label')?.textContent).toBe('Harness')
      expect(row(mind).querySelector('input[value="own"]')?.closest('label')?.textContent).toBe('Your own')
      // Harness's model has nothing to set.
      expect(input(mind, 'url').closest('[hidden]')).not.toBeNull()
      expect(shownButtons(mind)).toEqual([])
    }
    // The providers are a disclosure, closed.
    expect(root.querySelector('details')?.open).toBe(false)
  })

  it('shows nothing when signed out, or when Harness does not answer', async () => {
    await open({ error: 'signed out' })
    expect(text()).toBe('')
    ask.mockResolvedValue({ error: 'no answer' })
    await startChief(root, ask)
    expect(text()).toBe('')
  })

  it('Your own asks for the fields; Save only after a Test passed for exactly these values', async () => {
    await open(ALL_HARNESS, { test: 'passed' }, { test: 'passed' })
    choose('talk', 'own')
    expect(input('talk', 'url').closest('[hidden]')).toBeNull()
    expect(input('talk', 'url').placeholder).toBe('https://…')
    expect(seen(row('talk'))).toContain('Use an address that supports the Anthropic Messages API.')
    expect(input('talk', 'model').placeholder).toBe('Enter the model ID')
    expect(input('talk', 'key').type).toBe('password')
    // Nothing saved here yet: no key to say anything of.
    expect(input('talk', 'key').placeholder).toBe('')
    expect(seen(row('talk'))).not.toContain('Enter the API key for this address.')
    for (const [name, label] of [
      ['url', 'API address'],
      ['model', 'Model ID'],
      ['key', 'API key'],
    ]) {
      expect(input('talk', name).closest('label')?.textContent).toContain(label)
    }
    expect(shownButtons('talk')).toEqual(['Test', 'Save'])
    expect(button('talk', 'Save')?.disabled).toBe(true)

    type('talk', 'url', URL)
    type('talk', 'model', MODEL)
    type('talk', 'key', KEY)
    expect(button('talk', 'Save')?.disabled).toBe(true)
    await click('talk', 'Test')
    expect(ask).toHaveBeenLastCalledWith({ verb: 'test', mind: 'talk', fields: { url: URL, model: MODEL, key: KEY } })
    expect(said('talk')).toBe('Test passed. Save to apply.')
    expect(button('talk', 'Save')?.disabled).toBe(false)

    // Any edit: the test no longer speaks for these values.
    type('talk', 'model', 'their-other')
    expect(button('talk', 'Save')?.disabled).toBe(true)
    expect(said('talk')).toBe('')
    type('talk', 'model', MODEL)
    expect(button('talk', 'Save')?.disabled).toBe(true)
    await click('talk', 'Test')
    expect(button('talk', 'Save')?.disabled).toBe(false)

    // The other rows are untouched.
    expect(input('ideas', 'url').closest('[hidden]')).not.toBeNull()
  })

  it('says what each test came to, and only a pass lets Save', async () => {
    const words: [{ test: Tested }, string][] = [
      [{ test: 'unreachable' }, "Can't reach this address."],
      [{ test: 'key' }, 'The provider rejected this API key.'],
      [{ test: 'model' }, 'Model not found. Check the model ID.'],
      [{ test: 'format' }, "This address didn't return an Anthropic Messages API response."],
      [{ test: 'https' }, 'Use an HTTPS address.'],
      [{ test: 'passed' }, 'Test passed. Save to apply.'],
    ]
    await open(ALL_HARNESS, ...words.map(([answer]) => answer))
    choose('ideas', 'own')
    type('ideas', 'url', URL)
    type('ideas', 'model', MODEL)
    type('ideas', 'key', KEY)
    for (const [answer, line] of words) {
      await click('ideas', 'Test')
      expect(said('ideas')).toBe(line)
      expect(button('ideas', 'Save')?.disabled).toBe(answer.test !== 'passed')
    }
  })

  it('Save sends what passed, clears the key and reads again', async () => {
    await open(ALL_HARNESS, { test: 'passed' }, { test: 'passed', saved: true })
    choose('think', 'own')
    type('think', 'url', URL)
    type('think', 'model', MODEL)
    type('think', 'key', KEY)
    await click('think', 'Test')
    answering({ ...ALL_HARNESS, think: SAVED }, { test: 'passed', saved: true })
    await click('think', 'Save')
    await vi.waitFor(() => expect(ask).toHaveBeenLastCalledWith({ verb: 'read' }))
    expect(ask.mock.calls.map(([asked]) => asked)).toEqual([
      { verb: 'read' },
      { verb: 'test', mind: 'think', fields: { url: URL, model: MODEL, key: KEY } },
      { verb: 'set', mind: 'think', fields: { url: URL, model: MODEL, key: KEY } },
      { verb: 'read' },
    ])
    await vi.waitFor(() => expect(input('think', 'key').placeholder).toBe('Key saved'))
    expect(input('think', 'key').value).toBe('')
    expect(input('think', 'url').value).toBe(URL)
    expect(root.innerHTML).not.toContain(KEY)
  })

  it('a Save that did not save clears the key all the same', async () => {
    await open(ALL_HARNESS, { test: 'passed' }, { test: 'passed', saved: false })
    choose('talk', 'own')
    type('talk', 'url', URL)
    type('talk', 'model', MODEL)
    type('talk', 'key', KEY)
    await click('talk', 'Test')
    await click('talk', 'Save')
    // The key typed is gone with it, and Save waits for a test: that is what to do again.
    expect(said('talk')).toBe("Couldn't save. Enter your API key and test again.")
    expect(input('talk', 'key').value).toBe('')
    expect(button('talk', 'Save')?.disabled).toBe(true)
    // Save re-tests: one that fails now says why.
    answering(ALL_HARNESS, { test: 'passed' }, { test: 'key' })
    type('talk', 'key', KEY)
    await click('talk', 'Test')
    await click('talk', 'Save')
    expect(said('talk')).toBe('The provider rejected this API key.')
  })

  it('a key saved for the address may be left empty; a new address clears it and asks for one', async () => {
    await open({ ...ALL_HARNESS, talk: SAVED }, { test: 'passed' }, { test: 'passed' })
    expect(row('talk').querySelector<HTMLInputElement>('input[value="own"]')?.checked).toBe(true)
    expect(input('talk', 'url').value).toBe(URL)
    expect(input('talk', 'model').value).toBe(MODEL)
    expect(input('talk', 'key').placeholder).toBe('Key saved')
    expect(shownButtons('talk')).toEqual(['Use Harness', 'Test', 'Save'])
    await click('talk', 'Test')
    expect(ask).toHaveBeenLastCalledWith({ verb: 'test', mind: 'talk', fields: { url: URL, model: MODEL } })

    type('talk', 'key', KEY)
    type('talk', 'url', 'https://other.example')
    expect(input('talk', 'key').value).toBe('')
    expect(input('talk', 'key').placeholder).toBe('')
    expect(seen(row('talk'))).toContain('Enter the API key for this address.')
    type('talk', 'key', KEY)
    await click('talk', 'Test')
    expect(ask).toHaveBeenLastCalledWith({
      verb: 'test',
      mind: 'talk',
      fields: { url: 'https://other.example', model: MODEL, key: KEY },
    })
    // Back at the saved address, its key is there again.
    type('talk', 'url', URL)
    expect(seen(row('talk'))).not.toContain('Enter the API key for this address.')
    expect(input('talk', 'key').placeholder).toBe('Key saved')
  })

  it('says how each own model does on this computer', async () => {
    await open({
      talk: { ...SAVED, state: 'down' },
      ideas: { ...SAVED, state: 'key' },
      think: { ...SAVED, key: false, state: 'waiting' },
    })
    expect(seen(row('talk'))).toContain('Model not responding')
    expect(seen(row('ideas'))).toContain('API key rejected')
    expect(seen(row('think'))).toContain('Waiting for your API key on this computer.')
    // No new key while one syncs: the field asks for nothing, and Test waits for it.
    expect(input('think', 'key').closest('[hidden]')).not.toBeNull()
    expect(button('think', 'Test')?.disabled).toBe(true)
    // A new address is a new key.
    type('think', 'url', 'https://other.example')
    expect(input('think', 'key').closest('[hidden]')).toBeNull()
    expect(seen(row('think'))).toContain('Enter the API key for this address.')
  })

  it('Use Harness clears the mind, the key with it, and reads again', async () => {
    await open({ ...ALL_HARNESS, ideas: SAVED }, { saved: true })
    type('ideas', 'key', KEY)
    answering(ALL_HARNESS, { saved: true })
    await click('ideas', 'Use Harness')
    await vi.waitFor(() => expect(ask).toHaveBeenLastCalledWith({ verb: 'read' }))
    expect(ask.mock.calls.map(([asked]) => asked)).toEqual([
      { verb: 'read' },
      { verb: 'clear', mind: 'ideas' },
      { verb: 'read' },
    ])
    await vi.waitFor(() => expect(row('ideas').querySelector<HTMLInputElement>('input[value="harness"]')?.checked).toBe(true))
    expect(input('ideas', 'key').value).toBe('')
  })

  it('a Save of a saved key\'s address that did not save asks for a test again alone', async () => {
    await open({ ...ALL_HARNESS, talk: SAVED }, { test: 'passed' }, { test: 'passed', saved: false })
    await click('talk', 'Test')
    await click('talk', 'Save')
    expect(said('talk')).toBe("Couldn't save. Test again.")
    expect(input('talk', 'key').placeholder).toBe('Key saved')
  })

  it('Harness chosen over a saved own model asks for Use Harness alone', async () => {
    await open({ ...ALL_HARNESS, talk: SAVED }, { saved: false })
    choose('talk', 'harness')
    expect(input('talk', 'url').closest('[hidden]')).not.toBeNull()
    expect(shownButtons('talk')).toEqual(['Use Harness'])
    type('talk', 'key', KEY)
    await click('talk', 'Use Harness')
    expect(said('talk')).toBe("Couldn't save. Try again.")
    expect(input('talk', 'key').value).toBe('')
  })

  it('a test Harness gave no answer to', async () => {
    await open(ALL_HARNESS, { error: 'no answer' })
    choose('talk', 'own')
    type('talk', 'url', URL)
    type('talk', 'model', MODEL)
    type('talk', 'key', KEY)
    await click('talk', 'Test')
    expect(said('talk')).toBe('Harness didn’t respond.')
    expect(button('talk', 'Save')?.disabled).toBe(true)
  })

  it('a window drawn again leaves an older read unheard', async () => {
    let first: (answer: ChiefAnswer) => void = () => {}
    ask.mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
    const older = startChief(root, ask)
    root.replaceChildren()
    first(ALL_HARNESS)
    await older
    expect(text()).toBe('')
  })
})
