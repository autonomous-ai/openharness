// Every screen in every state, light and dark, at the window's size: what the design doc's Harness Device section
// points to. The lines are made up; the words around them are render's own.
import type { Models, Shown, Tested, View } from './api'
import { drawChief, pageOf, type Page, type Row } from './chief'
import { render } from './screens'

// focused draws the primary button's focus ring, which a page shows on one element at a time (gallery.html).
export const STATES: { name: string; view: View; focused?: true }[] = [
  { name: 'Install · working', view: { screen: 'install', phase: 'working', lines: ['Installing tmux…'] } },
  {
    name: 'Install · working, terminal',
    view: { screen: 'install', phase: 'working', lines: ['Finish in the terminal…'] },
  },
  {
    name: 'Install · failed',
    view: {
      screen: 'install',
      phase: 'failed',
      lines: [
        '==> Installing Harness',
        '==> Downloading the CLI',
        // 120 characters, the longest line Rust sends.
        'curl: (6) Could not resolve host: cdn.autonomous.ai while fetching https://cdn.autonomous.ai/harness/cli/macos-arm64.tgz',
        'exit 6',
      ],
    },
  },
  { name: 'Sign in · offer', view: { screen: 'sign_in', phase: 'offer', lines: [] } },
  { name: 'Sign in · offer, focused', view: { screen: 'sign_in', phase: 'offer', lines: [] }, focused: true },
  { name: 'Sign in · working', view: { screen: 'sign_in', phase: 'working', lines: [] } },
  { name: 'Sign in · browser', view: { screen: 'sign_in', phase: 'browser', lines: [] } },
  {
    name: 'Sign in · browser, waiting',
    view: { screen: 'sign_in', phase: 'browser', lines: ['Harness is finishing an update'] },
  },
  { name: 'Sign in · failed', view: { screen: 'sign_in', phase: 'failed', lines: ['Sign-in did not finish.'] } },
]

// The window's size in tauri.conf.json, and Chief models' (model.rs window_size).
const WIDTH = 420
const HEIGHT = 320
const CHIEF_HEIGHT = 600

// Chief models in every state, at its own size (model.rs window_size). Made-up addresses, models and keys only; a typed
// key is an input's value, never in the markup.
const URL = 'https://models.example'
const MODEL = 'their-talk'
const HARNESS: Shown = { own: false }
const OWN: Shown = { own: true, url: URL, model: MODEL, key: true }
const ALL_HARNESS: Models = { talk: HARNESS, ideas: HARNESS, think: HARNESS }
const TYPED = { own: true, url: URL, model: MODEL, key: 'sk-made-up-0123' }

/** The page for these models, with Talk as the person has it now. */
function chief(models: Models, talk: Partial<Row> = {}): Page {
  const page = pageOf(models)
  Object.assign(page.rows.talk, talk)
  return page
}

const TESTED: [string, Tested][] = [
  ["can't reach", 'unreachable'],
  ['key rejected', 'key'],
  ['model not found', 'model'],
  ['not the Messages API', 'format'],
  ['not HTTPS', 'https'],
]

export const CHIEF_STATES: { name: string; page: Page }[] = [
  { name: 'Chief models · all Harness', page: chief(ALL_HARNESS) },
  { name: 'Chief models · own, key saved', page: chief({ ...ALL_HARNESS, talk: OWN }) },
  // Taller than the window: it scrolls.
  { name: 'Chief models · two own', page: chief({ ...ALL_HARNESS, talk: OWN, ideas: OWN }) },
  {
    name: 'Chief models · test passed',
    page: chief(ALL_HARNESS, { ...TYPED, said: 'passed', passed: { url: URL, model: MODEL, key: TYPED.key } }),
  },
  // An address that is not https is shown as one.
  ...TESTED.map(([name, said]) => ({
    name: `Chief models · ${name}`,
    page: chief(ALL_HARNESS, { ...TYPED, ...(said === 'https' && { url: 'http://models.example' }), said }),
  })),
  { name: 'Chief models · not responding', page: chief({ ...ALL_HARNESS, talk: { ...OWN, state: 'down' } }) },
  { name: 'Chief models · API key rejected', page: chief({ ...ALL_HARNESS, talk: { ...OWN, state: 'key' } }) },
  {
    name: 'Chief models · waiting for the key',
    page: chief({ ...ALL_HARNESS, talk: { ...OWN, key: false, state: 'waiting' } }),
  },
  { name: 'Chief models · new address', page: chief({ ...ALL_HARNESS, talk: OWN }, { url: 'https://other.example' }) },
  { name: 'Chief models · Harness over own', page: chief({ ...ALL_HARNESS, talk: OWN }, { own: false }) },
  { name: 'Chief models · not saved', page: chief(ALL_HARNESS, { ...TYPED, key: '', said: 'unsaved_key' }) },
  { name: 'Chief models · not saved, key saved', page: chief({ ...ALL_HARNESS, talk: OWN }, { said: 'unsaved_test' }) },
  { name: 'Chief models · no answer', page: chief(ALL_HARNESS, { ...TYPED, said: 'no_answer' }) },
]

function theme(name: 'light' | 'dark'): HTMLElement {
  const section = document.createElement('section')
  section.className = 'theme'
  section.dataset.theme = name

  // The menu bar draws the tray icon as a template: black on a light bar, white on a dark one (gallery.html).
  const bar = document.createElement('div')
  bar.className = 'bar'
  const tray = document.createElement('img')
  tray.className = 'tray'
  tray.src = '../src-tauri/icons/tray.png'
  tray.alt = 'Harness Device'
  bar.append(tray)

  const grid = document.createElement('div')
  grid.className = 'grid'
  for (const { name: caption, view, focused } of STATES) {
    const figure = document.createElement('figure')
    const frame = document.createElement('div')
    frame.className = focused ? 'frame focused' : 'frame'
    frame.style.width = `${WIDTH}px`
    frame.style.height = `${HEIGHT}px`
    // The gallery's buttons do nothing.
    render(frame, view, () => {})
    const label = document.createElement('figcaption')
    label.textContent = caption
    figure.append(frame, label)
    grid.append(figure)
  }
  for (const { name: caption, page } of CHIEF_STATES) {
    const figure = document.createElement('figure')
    const frame = document.createElement('div')
    frame.className = 'frame chief'
    frame.style.width = `${WIDTH}px`
    frame.style.height = `${CHIEF_HEIGHT}px`
    drawChief(frame, page)
    const label = document.createElement('figcaption')
    label.textContent = caption
    figure.append(frame, label)
    grid.append(figure)
  }

  section.append(bar, grid)
  return section
}

/** Draws every state, once light and once dark. */
export function draw(root: HTMLElement): void {
  // Drawn apart from the page, so render's focus lands on none of the windows.
  root.replaceChildren(theme('light'), theme('dark'))
}

// gallery.html has #gallery; a test imports draw without one.
const gallery = document.getElementById('gallery')
if (gallery) draw(gallery)
