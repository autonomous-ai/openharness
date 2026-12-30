import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentWindow, type Window } from '@tauri-apps/api/window'
import { chiefModels, onView, view, type View } from './api'
import { start } from './main'

vi.mock('./api')
vi.mock('@tauri-apps/api/window')

describe('main', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    document.body.innerHTML = '<div id="app"></div>'
    vi.mocked(onView).mockResolvedValue(() => {})
  })

  it('a view event that comes before view() answers wins over the answer', async () => {
    let push: (next: View | null) => void = () => {}
    vi.mocked(onView).mockImplementation(async (listener) => {
      push = listener
      return () => {}
    })
    let answer: (older: View | null) => void = () => {}
    vi.mocked(view).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const started = start(document.getElementById('app')!)
    await vi.waitFor(() => expect(view).toHaveBeenCalled())

    push({ screen: 'sign_in', phase: 'browser', lines: [] })
    answer({ screen: 'sign_in', phase: 'offer', lines: [] })
    await started
    expect(document.querySelector('h1')?.textContent).toBe('Finish in your browser')
  })

  it('Chief models draws its own screen, read through its own command', async () => {
    vi.mocked(chiefModels).mockResolvedValue({ talk: { own: false }, ideas: { own: false }, think: { own: false } })
    let push: (next: View | null) => void = () => {}
    vi.mocked(onView).mockImplementation(async (listener) => {
      push = listener
      return () => {}
    })
    vi.mocked(view).mockResolvedValue({ screen: 'chief_models', phase: 'offer', lines: [] })
    await start(document.getElementById('app')!)
    await vi.waitFor(() => expect(document.querySelector('h1')?.textContent).toBe('Chief models'))
    expect(chiefModels).toHaveBeenCalledWith({ verb: 'read' })

    push({ screen: 'sign_in', phase: 'offer', lines: [] })
    expect(document.querySelector('h1')?.textContent).toBe('Sign in')
    push(null)
    expect(document.getElementById('app')?.textContent).toBe('')
  })

  // The menu's row clicked again while it is open brings it forward: what is typed stays.
  it('Chief models shown again while open keeps what is typed', async () => {
    vi.mocked(chiefModels).mockResolvedValue({ talk: { own: false }, ideas: { own: false }, think: { own: false } })
    let push: (next: View | null) => void = () => {}
    vi.mocked(onView).mockImplementation(async (listener) => {
      push = listener
      return () => {}
    })
    const chief: View = { screen: 'chief_models', phase: 'offer', lines: [] }
    vi.mocked(view).mockResolvedValue(chief)
    await start(document.getElementById('app')!)
    const url = () => document.querySelector<HTMLInputElement>('[data-mind="talk"] input[name="url"]')!
    await vi.waitFor(() => expect(url()).not.toBeNull())
    url().value = 'https://models.example'
    push(chief)
    expect(url().value).toBe('https://models.example')
    expect(chiefModels).toHaveBeenCalledTimes(1)
    // Closed, and opened again: read afresh.
    push(null)
    push(chief)
    await vi.waitFor(() => expect(chiefModels).toHaveBeenCalledTimes(2))
  })

  it('Escape closes the window', async () => {
    const close = vi.fn().mockResolvedValue(undefined)
    vi.mocked(getCurrentWindow).mockReturnValue({ close } as unknown as Window)
    vi.mocked(view).mockResolvedValue({ screen: 'install', phase: 'failed', lines: ['exit 6'] })
    await start(document.getElementById('app')!)

    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(close).toHaveBeenCalled()
  })
})
