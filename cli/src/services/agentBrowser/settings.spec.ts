import { describe, expect, it } from 'vitest'
import { clampWindow, defaultSettings, humanMode, parseSettings, publicSettings, screenSize, settingsHash, type BrowserSettings } from './settings.js'

const host = { timeZone: 'Asia/Ho_Chi_Minh', languages: 'vi-VN' }

const withProxy: BrowserSettings = {
  ...defaultSettings(host),
  proxy: { scheme: 'socks5', host: 'proxy.example.com', port: 1080, username: 'me', password: 'secret-pw' },
}

describe('agent browser settings', () => {
  // Portrait by default: the Desktop's Browser panel sits beside the chat and is taller than wide.
  it("defaults follow the machine's zone and language, on a portrait screen", () => {
    expect(defaultSettings(host)).toEqual({
      proxy: null,
      timeZone: null,
      languages: 'vi-VN',
      screen: '1080x1920',
      humanInput: true,
      humanSpeed: 'normal',
      device: null,
    })
    expect(humanMode(defaultSettings(host))).toBe('normal')
  })

  it('parseSettings rejects an unknown screen, a bad port, a host with spaces, and an unknown zone', () => {
    const current = defaultSettings(host)
    const raw = { ...withProxy, proxy: { ...withProxy.proxy } }
    expect(parseSettings(raw, current)).toEqual(withProxy)
    expect(() => parseSettings({ ...raw, screen: '800x600' }, current)).toThrow(/screen/)
    // Rotated monitors beside the landscape ones.
    for (const screen of ['1080x1920', '1200x1920', '1050x1680', '1920x1080', '1366x768']) {
      expect(parseSettings({ ...raw, screen }, current).screen).toBe(screen)
    }
    for (const port of [0, 65536, 80.5, '80']) {
      expect(() => parseSettings({ ...raw, proxy: { ...raw.proxy, port } }, current)).toThrow(/proxy\.port/)
    }
    expect(() => parseSettings({ ...raw, proxy: { ...raw.proxy, host: 'proxy example.com' } }, current)).toThrow(
      /proxy\.host/,
    )
    expect(() => parseSettings({ ...raw, timeZone: 'Mars/Base' }, current)).toThrow(/timeZone/)
    expect(() => parseSettings({ ...raw, timeZone: '+07:00' }, current)).toThrow(/timeZone/)
    expect(parseSettings({ ...raw, timeZone: 'Europe/Berlin' }, current).timeZone).toBe('Europe/Berlin')
    expect(() => parseSettings({ ...raw, languages: 'vi-VN, not a tag' }, current)).toThrow(/languages/)
    expect(() => parseSettings({ ...raw, humanSpeed: 'warp' }, current)).toThrow(/humanSpeed/)
    expect(() => parseSettings({ ...raw, device: { gpuVendor: 'x', gpuRenderer: 'y', cpuCores: 0, memoryGb: 8 } }, current)).toThrow(
      /device\.cpuCores/,
    )
    expect(() => parseSettings(null, current)).toThrow(/settings/)
  })

  it('parseSettings rejects a field of the wrong type, too long, empty or too many languages', () => {
    const current = defaultSettings(host)
    const raw = { ...withProxy, proxy: { ...withProxy.proxy } }
    expect(() => parseSettings({ ...raw, humanInput: 'yes' }, current)).toThrow(/humanInput/)
    expect(() => parseSettings({ ...raw, timeZone: 7 }, current)).toThrow(/timeZone/)
    expect(() => parseSettings({ ...raw, languages: ['vi-VN'] }, current)).toThrow(/languages/)
    expect(() => parseSettings({ ...raw, languages: 'en,'.repeat(70) + 'en' }, current)).toThrow(/languages/)
    expect(() => parseSettings({ ...raw, languages: Array(11).fill('en').join(',') }, current)).toThrow(/languages/)
    expect(() => parseSettings({ ...raw, device: { gpuVendor: ' ', gpuRenderer: 'y', cpuCores: 8, memoryGb: 8 } }, current)).toThrow(
      /device\.gpuVendor/,
    )
  })

  it('saving without a password keeps the stored one', () => {
    const { password: _password, ...proxy } = withProxy.proxy!
    const saved = parseSettings({ ...withProxy, proxy: { ...proxy, passwordSet: true } }, withProxy)
    expect(saved.proxy?.password).toBe('secret-pw')
    expect(parseSettings({ ...withProxy, proxy: { ...proxy, password: 'new-pw' } }, withProxy).proxy?.password).toBe('new-pw')
  })

  it('a proxy changed in scheme, host, port or username never gets the stored password', () => {
    const { password: _password, ...proxy } = withProxy.proxy!
    for (const changed of [{ scheme: 'http' }, { host: 'other.example.com' }, { port: 1081 }, { username: 'you' }]) {
      expect(parseSettings({ ...withProxy, proxy: { ...proxy, ...changed } }, withProxy).proxy?.password, JSON.stringify(changed)).toBe('')
    }
    expect(parseSettings({ ...withProxy, proxy }, defaultSettings(host)).proxy?.password).toBe('')
  })

  it('publicSettings never contains the password', () => {
    const shown = publicSettings(withProxy)
    expect(JSON.stringify(shown)).not.toContain('secret-pw')
    expect(shown).toEqual({
      ...withProxy,
      proxy: { scheme: 'socks5', host: 'proxy.example.com', port: 1080, username: 'me', passwordSet: true },
    })
    expect(publicSettings(defaultSettings(host)).proxy).toBeNull()
  })

  it('settingsHash ignores human input and changes with every other field', () => {
    const base = settingsHash(withProxy)
    expect(settingsHash({ ...withProxy, humanInput: false, humanSpeed: 'fast' })).toBe(base)
    const proxy = withProxy.proxy!
    const changed: BrowserSettings[] = [
      { ...withProxy, proxy: null },
      { ...withProxy, proxy: { ...proxy, scheme: 'http' } },
      { ...withProxy, proxy: { ...proxy, host: 'other.example.com' } },
      { ...withProxy, proxy: { ...proxy, port: 1081 } },
      { ...withProxy, proxy: { ...proxy, username: 'you' } },
      { ...withProxy, proxy: { ...proxy, password: 'other-pw' } },
      { ...withProxy, timeZone: 'Europe/Berlin' },
      { ...withProxy, languages: 'en-US' },
      { ...withProxy, screen: '1366x768' },
      { ...withProxy, device: { gpuVendor: 'Apple', gpuRenderer: 'Apple M2', cpuCores: 8, memoryGb: 8 } },
    ]
    for (const s of changed) expect(settingsHash(s)).not.toBe(base)
  })

  it('humanMode is off when human input is off', () => {
    expect(humanMode({ ...withProxy, humanInput: false, humanSpeed: 'slow' })).toBe('off')
    expect(humanMode({ ...withProxy, humanSpeed: 'fast' })).toBe('fast')
  })

  // The frame carries the screen's size: the Desktop's List draws the Browser card in its shape.
  it('screenSize reads the screen as its width and height', () => {
    expect(screenSize('1080x1920')).toEqual({ width: 1080, height: 1920 })
    expect(screenSize('1366x768')).toEqual({ width: 1366, height: 768 })
  })

  // A state file written by hand, or by a build with other screens, may hold any string: none of them is a size.
  it('screenSize is null for anything but a screen it offers, and clampWindow then holds the default screen', () => {
    for (const screen of ['bogus', '800x600', '1080x', '']) expect(screenSize(screen), screen).toBeNull()
    expect(clampWindow(1500, 2500, 'bogus')).toEqual({ width: 1080, height: 1920 })
  })

  // Chrome's window takes the panel's size, held to the screen (spec: The window fits the panel). No floor: Chrome
  // keeps its own minimum and answers the size it set.
  it('clampWindow rounds, holds the screen, and is null for anything but two sizes of at least one pixel', () => {
    expect(clampWindow(1137.4, 843.6, '1920x1080')).toEqual({ width: 1137, height: 844 })
    // The Browser panel beside a chat gets a window of exactly its size, a narrow one too.
    expect(clampWindow(780, 935, '1080x1920')).toEqual({ width: 780, height: 935 })
    expect(clampWindow(400, 900, '1080x1920')).toEqual({ width: 400, height: 900 })
    expect(clampWindow(600, 300, '1920x1080')).toEqual({ width: 600, height: 300 })
    expect(clampWindow(1500, 2500, '1080x1920')).toEqual({ width: 1080, height: 1920 })
    expect(clampWindow(2560, 1440, '1920x1080')).toEqual({ width: 1920, height: 1080 })
    expect(clampWindow(1500, 900, '1366x768')).toEqual({ width: 1366, height: 768 })
    expect(clampWindow(1920, 1080, '1920x1080')).toEqual({ width: 1920, height: 1080 })
    expect(clampWindow(10, 5000, '1080x1920')).toEqual({ width: 10, height: 1920 })
    for (const [width, height] of [[0, 800], [0.4, 800], [Number.MIN_VALUE, 800], [1200, -1], ['1200', 800], [1200, null], [undefined, 800], [Number.NaN, 800], [1200, Number.POSITIVE_INFINITY]]) {
      expect(clampWindow(width, height, '1920x1080'), `${String(width)}x${String(height)}`).toBeNull()
    }
  })
})
