// Chief models: each of Chief's three tasks on Harness's model or the person's own, as `harness chief model` says,
// through the app's own command. What comes from outside (an address, a model) reaches the page through textContent
// and an input's value only. The key typed goes with Test and Save and is kept no longer: Save and Use Harness clear it.
import type { ChiefAnswer, ChiefAsk, Mind, Models, Shown, Tested } from './api'

export type Ask = (ask: ChiefAsk) => Promise<ChiefAnswer>

const MINDS: Mind[] = ['talk', 'ideas', 'think']

const TASKS: Record<Mind, [string, string]> = {
  talk: ['Talk', 'Answers your questions'],
  ideas: ['Ideas', 'Suggests what to try next'],
  think: ['Think', 'Finds what needs your attention in agent conversations'],
}

const RESULTS: Record<Said, string> = {
  passed: 'Test passed. Save to apply.',
  unreachable: "Can't reach this address.",
  key: 'The provider rejected this API key.',
  model: 'Model not found. Check the model ID.',
  format: "This address didn't return an Anthropic Messages API response.",
  https: 'Use an HTTPS address.',
  // A Save takes the typed key and the test with it, whether it saved or not: what to do again.
  unsaved: "Couldn't save. Try again.",
  unsaved_key: "Couldn't save. Enter your API key and test again.",
  unsaved_test: "Couldn't save. Test again.",
  no_answer: 'Harness didn’t respond.',
}

const STATES: Record<NonNullable<Shown['state']>, string> = {
  down: 'Model not responding',
  key: 'API key rejected',
  waiting: 'Waiting for your API key on this computer.',
}

type Said = Tested | 'unsaved' | 'unsaved_key' | 'unsaved_test' | 'no_answer'

interface Values {
  url: string
  model: string
  key: string
}

/** One task as the person has it now: their choice, the fields, and the last outcome. */
export interface Row extends Values {
  own: boolean
  /** The values a Test passed for, until the next edit: Save sends exactly these. */
  passed?: Values
  said?: Said
  busy?: boolean
}

/** What the screen draws: each task as Harness says it is, and as the person has it now. */
export interface Page {
  models: Models
  rows: Record<Mind, Row>
}

export function pageOf(models: Models): Page {
  const row = (shown: Shown): Row => ({ own: shown.own, url: shown.url ?? '', model: shown.model ?? '', key: '' })
  return { models, rows: { talk: row(models.talk), ideas: row(models.ideas), think: row(models.think) } }
}

/** Whether the page holds what the person typed or chose and has not saved, or an ask under way. */
function holds(page: Page): boolean {
  return MINDS.some((mind) => {
    const row = page.rows[mind], shown = page.models[mind]
    return !!row.busy || row.key !== '' || row.own !== shown.own || row.url !== (shown.url ?? '') || row.model !== (shown.model ?? '')
  })
}

function isModels(answer: ChiefAnswer | undefined): answer is Models {
  return !!answer && MINDS.every((mind) => typeof (answer as Partial<Models>)[mind]?.own === 'boolean')
}

function same(a: Values, b: Values): boolean {
  return a.url === b.url && a.model === b.model && a.key === b.key
}

/** The address is the one saved, with its key: the key may be left empty, or is on its way. */
function savedAddress(shown: Shown, row: Row): boolean {
  return shown.own && row.url === shown.url
}

/** No new key is asked for while the saved one syncs to this computer. */
function waiting(shown: Shown, row: Row): boolean {
  return savedAddress(shown, row) && shown.state === 'waiting'
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

interface Hands {
  choose(own: boolean): void
  edit(field: keyof Values, value: string): void
  test(): void
  save(): void
  useHarness(): void
}

/** One task's row, and what brings its changing parts up to date with `row`. */
function task(mind: Mind, shown: Shown, row: Row, hands: Hands): { section: HTMLElement; sync: () => void } {
  const [name, line] = TASKS[mind]
  const section = element('section', 'task')
  section.dataset.mind = mind
  section.setAttribute('aria-labelledby', `${mind}-name`)

  const head = element('div', 'task-head')
  const words = element('div', 'task-words')
  const title = element('p', 'task-name', name)
  title.id = `${mind}-name`
  words.append(title, element('p', 'meta', line))
  const choice = element('div', 'choice')
  choice.setAttribute('role', 'radiogroup')
  choice.setAttribute('aria-labelledby', `${mind}-name`)
  const radios = (['harness', 'own'] as const).map((value) => {
    const label = element('label', 'choice-item')
    const radio = element('input', '')
    radio.type = 'radio'
    radio.name = `${mind}-choice`
    radio.value = value
    radio.checked = row.own === (value === 'own')
    radio.addEventListener('change', () => hands.choose(value === 'own'))
    label.append(radio, value === 'own' ? 'Your own' : 'Harness')
    choice.append(label)
    return radio
  })
  head.append(words, choice)
  section.append(head)

  // How their model does on this computer, as Harness last saw it.
  if (shown.own && shown.state) {
    const state = element('p', shown.state === 'waiting' ? 'meta' : 'meta error', STATES[shown.state])
    section.append(state)
  }

  const fields = element('div', 'fields')
  const field = (key: keyof Values, label: string, type: string, placeholder: string) => {
    const wrap = element('label', 'field')
    const input = element('input', 'input')
    input.type = type
    input.name = key
    input.placeholder = placeholder
    input.value = row[key]
    input.autocomplete = 'off'
    input.spellcheck = false
    input.addEventListener('input', () => hands.edit(key, input.value))
    wrap.append(element('span', 'field-label', label), input)
    return { wrap, input }
  }
  const url = field('url', 'API address', 'url', 'https://…')
  const urlHelp = element('p', 'meta', 'Use an address that supports the Anthropic Messages API.')
  urlHelp.id = `${mind}-url-help`
  url.input.setAttribute('aria-describedby', urlHelp.id)
  url.wrap.append(urlHelp)
  const model = field('model', 'Model ID', 'text', 'Enter the model ID')
  const key = field('key', 'API key', 'password', '')
  const keyNote = element('p', 'meta', 'Enter the API key for this address.')
  keyNote.id = `${mind}-key-note`
  key.wrap.append(keyNote)
  fields.append(url.wrap, model.wrap, key.wrap)
  section.append(fields)

  const result = element('p', 'result')
  result.setAttribute('role', 'status')
  section.append(result)

  // Secondary first, primary last, as every dialog's.
  const buttons = element('div', 'buttons')
  const button = (label: string, primary: boolean, press: () => void) => {
    const node = element('button', primary ? 'button primary' : 'button', label)
    node.type = 'button'
    node.addEventListener('click', press)
    buttons.append(node)
    return node
  }
  const useHarness = button('Use Harness', false, hands.useHarness)
  const test = button('Test', false, hands.test)
  const save = button('Save', true, hands.save)
  section.append(buttons)

  const sync = () => {
    const kept = savedAddress(shown, row)
    const syncing = waiting(shown, row)
    radios.forEach((radio) => (radio.disabled = !!row.busy))
    fields.hidden = !row.own
    key.wrap.hidden = syncing
    key.input.placeholder = kept && shown.key ? 'Key saved' : ''
    if (key.input.value !== row.key) key.input.value = row.key
    keyNote.hidden = !shown.own || kept
    if (keyNote.hidden) key.input.removeAttribute('aria-describedby')
    else key.input.setAttribute('aria-describedby', keyNote.id)
    result.textContent = row.said ? RESULTS[row.said] : ''
    result.className = row.said && row.said !== 'passed' ? 'result error' : 'result'
    useHarness.hidden = !shown.own
    test.hidden = save.hidden = !row.own
    test.disabled = !!row.busy || (syncing && row.key === '')
    save.disabled = !!row.busy || !row.passed
    buttons.hidden = useHarness.hidden && test.hidden
    if (row.busy) section.setAttribute('aria-busy', 'true')
    else section.removeAttribute('aria-busy')
  }
  sync()
  return { section, sync }
}

/** The screen's words around the tasks, and each task from `page`. */
function fill(screen: HTMLElement, page: Page, hands: (mind: Mind, sync: () => void) => Hands): void {
  const content = element('div', 'content')
  const heading = element('h1', 'heading', 'Chief models')
  heading.id = 'heading'
  content.append(
    heading,
    element('p', 'body', 'Choose a model for each task. Your choices apply to all your computers.'),
    element('p', 'body muted', "If your model fails, that task pauses. Chief won't switch to a Harness model."),
  )
  const tasks = MINDS.map((mind) => {
    let sync = () => {}
    const drawn = task(mind, page.models[mind], page.rows[mind], hands(mind, () => sync()))
    sync = drawn.sync
    return drawn.section
  })
  // One form around the tasks: a radio group is the form's, so two screens in one page (the gallery's) keep apart.
  // Nothing submits it.
  const form = element('form', 'tasks')
  form.addEventListener('submit', (event) => event.preventDefault())
  form.append(...tasks)
  const footer = element('div', 'content')
  const disclosure = element('details', 'disclosure')
  disclosure.append(
    element(
      'summary',
      'meta',
      "Harness still handles speech. Its servers use parts of your conversations, agent messages and choices to check what you meant and flag actions you can’t undo.",
    ),
  )
  const providers = element('ul', 'meta providers')
  providers.append(element('li', '', 'Deepgram (speech recognition)'), element('li', '', 'ElevenLabs (voice)'))
  disclosure.append(providers)
  footer.append(
    element('p', 'meta', 'Your API key syncs across your computers and goes to the model address you enter.'),
    disclosure,
  )
  screen.replaceChildren(content, form, footer)
}

/** Draws `page` as it stands, its buttons doing nothing: the gallery's. */
export function drawChief(root: HTMLElement, page: Page): void {
  const screen = element('main', 'screen chief')
  const idle: Hands = { choose() {}, edit() {}, test() {}, save() {}, useHarness() {} }
  fill(screen, page, () => idle)
  root.replaceChildren(screen)
}

/** Opens the screen in root: reads what is set, then answers the person. Signed out, or with no answer, it shows
 *  nothing. A screen root no longer holds hears nothing more. [held]: told as the page comes to hold what was typed
 *  or an ask under way, and as it is empty again; an update of the app waits for it. */
export async function startChief(root: HTMLElement, ask: Ask, held: (is: boolean) => void = () => {}): Promise<void> {
  const screen = element('main', 'screen chief')
  root.replaceChildren(screen)
  const here = () => screen.isConnected
  let holding = false
  /** The page shown: one a read has replaced tells nothing more. */
  let current: Page | undefined
  const tell = (is: boolean) => {
    if (is === holding) return
    holding = is
    held(is)
  }
  const empty = () => {
    screen.replaceChildren()
    current = undefined
    tell(false)
  }

  const read = async () => {
    const answer = await ask({ verb: 'read' })
    if (!here()) return
    if (!isModels(answer)) return empty()
    const page = current = pageOf(answer)
    fill(screen, page, (mind, sync) => hands(page, mind, sync))
    tell(holds(page))
  }

  const hands = (page: Page, mind: Mind, drawn: () => void): Hands => {
    const sync = () => {
      drawn()
      if (page === current) tell(holds(page))
    }
    const row = page.rows[mind]
    const shown = page.models[mind]
    // The key goes from the page once the action that took it has run.
    const forget = () => {
      row.key = ''
      row.passed = undefined
    }
    const run = async (asked: ChiefAsk, then: (answer: ChiefAnswer) => Promise<void> | void) => {
      row.busy = true
      row.said = undefined
      sync()
      const answer = await ask(asked)
      if (!here()) return
      // Signed out since it opened: nothing more to show, as on opening.
      if ('error' in answer && answer.error === 'signed out') return empty()
      await then(answer)
      row.busy = false
      sync()
    }
    const fields = (values: Values) => ({
      url: values.url,
      model: values.model,
      ...(values.key !== '' && { key: values.key }),
    })
    return {
      choose(own) {
        row.own = own
        sync()
      },
      edit(name, value) {
        // A new address is a new key: one typed for the saved address is not sent to another.
        if (name === 'url' && savedAddress(shown, row) && value !== shown.url) row.key = ''
        row[name] = value
        // Any edit: the test no longer speaks for what the fields hold.
        row.said = undefined
        row.passed = undefined
        sync()
      },
      test() {
        const values = { url: row.url, model: row.model, key: row.key }
        void run({ verb: 'test', mind, fields: fields(values) }, (answer) => {
          if (!same(values, row)) return
          row.said = 'test' in answer && answer.test ? answer.test : 'no_answer'
          row.passed = row.said === 'passed' ? values : undefined
        })
      },
      save() {
        const values = row.passed
        if (!values) return
        void run({ verb: 'set', mind, fields: fields(values) }, async (answer) => {
          forget()
          if ('saved' in answer && answer.saved) return read()
          if ('test' in answer && answer.test && answer.test !== 'passed') row.said = answer.test
          else row.said = !('saved' in answer) ? 'no_answer' : values.key ? 'unsaved_key' : 'unsaved_test'
        })
      },
      useHarness() {
        void run({ verb: 'clear', mind }, async (answer) => {
          forget()
          if ('saved' in answer && answer.saved) return read()
          row.said = 'saved' in answer ? 'unsaved' : 'no_answer'
        })
      },
    }
  }

  await read()
}
