/** A real Chrome with no window, driven over its own protocol: the page is tried as a person uses it, with no new
 *  dependency. Null where no Chrome is installed. */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PLACES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']

export const chrome = (): string | null => PLACES.find((path) => existsSync(path)) ?? null

export interface Browser {
  send(method: string, params?: object): Promise<Record<string, unknown>>
  goto(url: string): Promise<void>
  /** What [expression] is on the page, awaited. */
  run<T>(expression: string): Promise<T>
  /** Waits until [expression] is true there. */
  until(expression: string, ms?: number): Promise<void>
  /** A real click in the middle of the first [selector] that holds [text]. */
  click(selector: string, text?: string): Promise<void>
  type(text: string): Promise<void>
  key(key: string): Promise<void>
  size(width: number, height: number, dark?: boolean): Promise<void>
  picture(): Promise<Buffer>
  /** What the page said went wrong. */
  errors: string[]
  close(): Promise<void>
}

export async function openBrowser(path: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'chief-chrome-'))
  const child = spawn(path, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', '--disable-extensions', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const ended = new Promise<void>((done) => child.once('exit', () => done()))
  const root = await new Promise<string>((done, fail) => {
    let said = ''
    child.stderr.on('data', (bytes: Buffer) => { said += bytes.toString(); const found = /ws:\/\/[^\s/]+/.exec(said); if (found) done(found[0].replace('ws:', 'http:')) })
    child.once('exit', () => fail(new Error('Chrome ended')))
  })
  const page = (await (await fetch(`${root}/json`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>).find((one) => one.type === 'page')!
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  const waiting = new Map<number, { done: (value: Record<string, unknown>) => void; fail: (error: Error) => void }>()
  const errors: string[] = []
  let count = 0
  socket.onmessage = ({ data }) => {
    const said = JSON.parse(String(data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: { exceptionDetails?: { text: string; exception?: { description?: string } }; entry?: { level: string; text: string } } }
    if (said.method === 'Runtime.exceptionThrown') errors.push(said.params!.exceptionDetails!.exception?.description ?? said.params!.exceptionDetails!.text)
    if (said.method === 'Log.entryAdded' && said.params!.entry!.level === 'error') errors.push(said.params!.entry!.text)
    const one = said.id === undefined ? undefined : waiting.get(said.id)
    if (!one) return
    waiting.delete(said.id!)
    if (said.error) one.fail(new Error(said.error.message)); else one.done(said.result ?? {})
  }
  const send: Browser['send'] = (method, params = {}) => new Promise((done, fail) => { waiting.set(count += 1, { done, fail }); socket.send(JSON.stringify({ id: count, method, params })) })
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable')
  const run = async <T>(expression: string): Promise<T> => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) as { result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  const until = async (expression: string, ms = 10_000): Promise<void> => {
    const end = Date.now() + ms
    // A page that loads itself again meanwhile has no answer yet.
    const isTrue = (): Promise<boolean> => run<boolean>(`!!(${expression})`).catch((error: Error) => { if (/navigated or closed|context was destroyed|Cannot find context/.test(error.message)) return false; throw error })
    while (!await isTrue()) {
      if (Date.now() > end) throw new Error(`Never true: ${expression}`)
      await new Promise((done) => setTimeout(done, 25))
    }
  }
  return {
    send, run, until, errors,
    async goto(url) { await send('Page.navigate', { url }); await until('document.readyState === "complete" && location.href !== "about:blank"') },
    async click(selector, text = '') {
      const find = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((one) => one.checkVisibility() && one.textContent.includes(${JSON.stringify(text)}))`
      await until(find)
      const { x, y } = await run<{ x: number; y: number }>(`(() => { const one = ${find}; one.scrollIntoView({ block: 'center' }); const at = one.getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 } })()`)
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    },
    async type(text) { await send('Input.insertText', { text }) },
    async key(key) { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, ...(key === 'Enter' ? { windowsVirtualKeyCode: 13, text: '\r' } : key.length === 1 && type === 'keyDown' ? { text: key } : {}) }) },
    async size(width, height, dark = false) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    },
    async picture() { return Buffer.from((await send('Page.captureScreenshot', { format: 'png' }))['data'] as string, 'base64') },
    async close() { socket.close(); child.kill(); await ended; rmSync(profile, { recursive: true, force: true, maxRetries: 5 }) },
  }
}
