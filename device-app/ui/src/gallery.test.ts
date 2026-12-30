/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'

import { CHIEF_STATES, draw, STATES } from './gallery'
import { drawChief } from './chief'
import { render } from './screens'
import styles from './styles.css?raw'

// Every screen with every phase the contract's screen table lists.
const CONTRACT_PAIRS = [
  'install.working',
  'install.failed',
  'sign_in.offer',
  'sign_in.working',
  'sign_in.browser',
  'sign_in.failed',
]

describe('gallery', () => {
  it('the gallery draws every state in both themes', () => {
    expect(STATES).toHaveLength(9)
    expect(new Set(STATES.map(({ view }) => `${view.screen}.${view.phase}`))).toEqual(new Set(CONTRACT_PAIRS))
    expect(STATES.find((state) => state.name === 'Install · working')?.view.lines).toEqual(['Installing tmux…'])
    expect(STATES.find((state) => state.name === 'Install · working, terminal')?.view.lines).toEqual([
      'Finish in the terminal…',
    ])

    const root = document.createElement('div')
    draw(root)

    for (const theme of ['light', 'dark']) {
      const frames = [...root.querySelectorAll<HTMLElement>(`[data-theme="${theme}"] .frame:not(.chief)`)]
      expect(frames).toHaveLength(STATES.length)
      frames.forEach((frame, i) => {
        expect(frame.style.width).toBe('420px')
        expect(frame.style.height).toBe('320px')
        expect(frame.closest('figure')?.querySelector('figcaption')?.textContent).toBe(STATES[i].name)

        const alone = document.createElement('div')
        render(alone, STATES[i].view, () => {})
        expect(frame.querySelector('.heading')?.textContent).toBe(alone.querySelector('.heading')?.textContent)
        expect(frame.innerHTML).toBe(alone.innerHTML)
      })

      const focused = root.querySelectorAll(`[data-theme="${theme}"] .frame.focused`)
      expect(focused).toHaveLength(1)
      expect(focused[0].querySelector('.primary')?.textContent).toBe('Sign in')

      const trays = root.querySelectorAll<HTMLImageElement>(`[data-theme="${theme}"] .bar img.tray`)
      expect(trays).toHaveLength(1)
      // A template image: the menu bar tints it for each theme.
      expect(trays[0].getAttribute('src')).toBe('../src-tauri/icons/tray.png')
    }
    expect(root.querySelectorAll('img.tray')).toHaveLength(2)
  })

  it('the gallery draws Chief models in every state, in both themes, at its own size', () => {
    expect(CHIEF_STATES.map(({ name }) => name)).toEqual([
      'Chief models · all Harness',
      'Chief models · own, key saved',
      'Chief models · two own',
      'Chief models · test passed',
      "Chief models · can't reach",
      'Chief models · key rejected',
      'Chief models · model not found',
      'Chief models · not the Messages API',
      'Chief models · not HTTPS',
      'Chief models · not responding',
      'Chief models · API key rejected',
      'Chief models · waiting for the key',
      'Chief models · new address',
      'Chief models · Harness over own',
      'Chief models · not saved',
      'Chief models · not saved, key saved',
      'Chief models · no answer',
    ])
    const root = document.createElement('div')
    draw(root)
    for (const theme of ['light', 'dark']) {
      const frames = [...root.querySelectorAll<HTMLElement>(`[data-theme="${theme}"] .frame.chief`)]
      expect(frames).toHaveLength(CHIEF_STATES.length)
      frames.forEach((frame, i) => {
        expect(frame.style.width).toBe('420px')
        expect(frame.style.height).toBe('600px')
        expect(frame.closest('figure')?.querySelector('figcaption')?.textContent).toBe(CHIEF_STATES[i].name)
        const alone = document.createElement('div')
        drawChief(alone, CHIEF_STATES[i].page)
        expect(frame.innerHTML).toBe(alone.innerHTML)
        expect(frame.querySelector('h1')?.textContent).toBe('Chief models')
        // Each frame's choices are its own page's, whatever the frames around it hold.
        for (const mind of ['talk', 'ideas', 'think'] as const) {
          const choice = CHIEF_STATES[i].page.rows[mind].own ? 'own' : 'harness'
          const radio = frame.querySelector<HTMLInputElement>(`[data-mind="${mind}"] input[value="${choice}"]`)
          expect(radio?.checked, `${CHIEF_STATES[i].name} ${mind}`).toBe(true)
        }
      })
    }
    // Every made-up key stays out of the markup.
    expect(root.innerHTML).not.toContain('sk-made-up')
  })

  // jsdom lays nothing out, so this holds the rule: with two tasks on Your own the window's column shrank its parts, and
  // both intro lines were 0 high under a rule through the heading (Windows, 2026-12-31).
  it('Chief models scrolls where it is taller than the window: no part of it shrinks', () => {
    const style = document.createElement('style')
    style.textContent = styles
    const root = document.createElement('div')
    document.head.append(style)
    document.body.append(root)
    try {
      draw(root)
      const screens = [...root.querySelectorAll<HTMLElement>('.screen.chief')]
      expect(screens).toHaveLength(2 * CHIEF_STATES.length)
      for (const screen of screens) {
        expect(getComputedStyle(screen).overflowY).toBe('auto')
        expect(screen.children.length).toBeGreaterThan(1)
        for (const part of screen.children) expect(getComputedStyle(part).flexShrink, part.className).toBe('0')
      }
    } finally {
      style.remove()
      root.remove()
    }
  })
})
