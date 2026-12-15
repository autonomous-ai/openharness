/**
 * The weekly sign-in pin guard (#5412): each engine's login, its pages caught and put through the daemon's own
 * signInPage. Here the logins are fakes, Node scripts that print a page as the real ones do; codex-hook-trust.yml runs
 * the real Claude Code and Codex with no network.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineLogin, SignInEngine } from '../lib/engineSignIn.js'
import { checkSignInPins } from '../../scripts/lib/signInPins.js'

const CLIENT = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const CODEX_CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann'
const claudePage = (redirect: string, client = CLIENT): string =>
  `https://claude.com/cai/oauth/authorize?code=true&client_id=${client}&response_type=code&redirect_uri=${encodeURIComponent(redirect)}&state=s`
const codexPage = (port: number, client = CODEX_CLIENT): string =>
  `https://auth.openai.com/oauth/authorize?response_type=code&client_id=${client}&redirect_uri=${encodeURIComponent(`http://localhost:${port}/auth/callback`)}&state=s`

const folders: string[] = []
afterEach(() => { while (folders.length) rmSync(folders.pop()!, { recursive: true, force: true }) })

interface Fake { logins: EngineLogin[]; ended: () => boolean }

/** A login that prints `printed` (in chunks, as given) and, for Claude, writes `browser` where its BROWSER would; it
 *  lives on until it is ended. */
function fake(printed: string[], browser: string | null = null, browserAfterMs = 0): Fake & { start: (engine: SignInEngine) => EngineLogin } {
  const folder = mkdtempSync(join(tmpdir(), 'sign-in-pins-'))
  folders.push(folder)
  const page = join(folder, 'page')
  const logins: EngineLogin[] = []
  let ended = false
  const script = `
    const chunks = ${JSON.stringify(printed)}
    let i = 0
    const next = () => { if (i < chunks.length) { process.stderr.write(chunks[i++]); setTimeout(next, 20) } }
    next()
    ${browser === null ? '' : `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(page)}, ${JSON.stringify(browser + '\n')}), ${browserAfterMs})`}
    setInterval(() => {}, 1000)`
  return {
    logins,
    ended: () => ended,
    start: (engine) => {
      const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] })
      const login: EngineLogin = {
        child,
        end: () => { ended = true; child.kill('SIGKILL') },
        ...(engine === 'claude' ? { page: () => { try { return readFileSync(page, 'utf8').trim() || null } catch { return null } } } : {}),
        // As the daemon's: its folder, the BROWSER page in it, is gone once the login is done.
        done: () => { rmSync(page, { force: true }) },
      }
      logins.push(login)
      return login
    },
  }
}

describe('the sign-in pin guard (#5412)', () => {
  it('passes Claude Code\'s printed and BROWSER pages and Codex\'s printed one as the daemon pins them, then ends each login', async () => {
    const claude = fake(['Opening browser...\nIf the browser didn\'t open, visit: ', claudePage('https://platform.claude.com/oauth/code/callback') + '\n'],
      claudePage('http://localhost:40411/callback'))
    const started = performance.now()
    expect(await checkSignInPins('claude', { timeoutMs: 20_000, start: claude.start })).toEqual([
      { engine: 'claude', from: 'printed', page: claudePage('https://platform.claude.com/oauth/code/callback'), verdict: 'ok' },
      { engine: 'claude', from: 'browser', page: claudePage('http://localhost:40411/callback'), verdict: 'ok' },
    ])
    expect(claude.ended() && performance.now() - started < 10_000).toBe(true)

    const codex = fake(['Starting local login server on http://localhost:1455.\n',
      'If your browser did not open, navigate to this URL to authenticate:\n\n', codexPage(1455) + '\n'])
    expect(await checkSignInPins('codex', { timeoutMs: 20_000, start: codex.start })).toEqual([
      { engine: 'codex', from: 'printed', page: codexPage(1455), verdict: 'ok' },
    ])
    expect(codex.ended()).toBe(true)
  })

  it('names the pin a changed page fails: the client, the redirect, Codex\'s port', async () => {
    const claude = fake(['visit: ' + claudePage('https://platform.claude.com/oauth/code/callback', '11111111-2222-3333-4444-555555555555') + '\n'],
      claudePage('http://localhost:40411/elsewhere'))
    expect((await checkSignInPins('claude', { timeoutMs: 20_000, start: claude.start })).map((c) => c.verdict)).toEqual(['client', 'redirect'])
    const codex = fake(['navigate to this URL to authenticate: ' + codexPage(1456) + '\n'])
    expect((await checkSignInPins('codex', { timeoutMs: 20_000, start: codex.start })).map((c) => c.verdict)).toEqual(['redirect'])
  })

  it('takes Claude Code\'s opaque printed page only beside a BROWSER page that passes, as the daemon does (#5460)', async () => {
    const opaque = 'https://claude.ai/oauth/authorize?z-' + 'a'.repeat(21) + '_' + 'B'.repeat(21)
    const passing = fake(['visit: ' + opaque + '\n'], claudePage('http://localhost:40411/callback'))
    expect((await checkSignInPins('claude', { timeoutMs: 20_000, start: passing.start })).map((c) => [c.from, c.verdict]))
      .toEqual([['printed', 'ok'], ['browser', 'ok']])
    const refused = fake(['visit: ' + opaque + '\n'], claudePage('http://localhost:40411/elsewhere'))
    expect((await checkSignInPins('claude', { timeoutMs: 20_000, start: refused.start })).map((c) => [c.from, c.verdict]))
      .toEqual([['printed', 'unconfirmed'], ['browser', 'redirect']])
    const alone = fake(['visit: ' + opaque + '\n'])
    expect((await checkSignInPins('claude', { timeoutMs: 1_500, start: alone.start })).map((c) => [c.from, c.verdict]))
      .toEqual([['printed', 'unconfirmed'], ['browser', 'none']])
    // BROWSER's page later than the daemon waits for it after the printed one: the daemon refuses the opaque page then.
    const late = fake(['visit: ' + opaque + '\n'], claudePage('http://localhost:40411/callback'), 5_000)
    expect((await checkSignInPins('claude', { timeoutMs: 20_000, start: late.start })).map((c) => [c.from, c.verdict]))
      .toEqual([['printed', 'unconfirmed'], ['browser', 'ok']])
    // Not its exact form (a 42-character key): checked as any printed page, and refused for its client.
    const near = fake(['visit: ' + opaque.slice(0, -1) + '\n'], claudePage('http://localhost:40411/callback'))
    expect((await checkSignInPins('claude', { timeoutMs: 20_000, start: near.start })).map((c) => c.verdict)).toEqual(['client', 'ok'])
  })

  it('reads a page through colour codes and across chunks, as the daemon does', async () => {
    const page = codexPage(1457)
    const codex = fake(['navigate to this URL to authenticate: \x1b[94m', page.slice(0, 40), page.slice(40), '\x1b[0m\n'])
    expect(await checkSignInPins('codex', { timeoutMs: 20_000, start: codex.start })).toEqual([
      { engine: 'codex', from: 'printed', page, verdict: 'ok' },
    ])
  })

  it('gives "none" for a page that never comes, and ends the login at its time', async () => {
    const claude = fake(['visit: ' + claudePage('https://platform.claude.com/oauth/code/callback') + '\n'])
    const checks = await checkSignInPins('claude', { timeoutMs: 1_500, start: claude.start })
    expect(checks.map((c) => [c.from, c.verdict])).toEqual([['printed', 'ok'], ['browser', 'none']])
    expect(checks[1].page).toBeNull()
    expect(claude.ended()).toBe(true)
    const silent = fake(['Nothing to see.\n'])
    expect(await checkSignInPins('codex', { timeoutMs: 1_500, start: silent.start })).toEqual([
      { engine: 'codex', from: 'printed', page: null, verdict: 'none' },
    ])
    expect(silent.ended()).toBe(true)
  })
})
