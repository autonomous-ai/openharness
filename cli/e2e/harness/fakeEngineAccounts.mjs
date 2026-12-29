// The accounts of the fake engines (fakeEngine.mjs): who a home is signed in as, its limits, and the engines' own logins
// and logouts, as Claude Code 2.1.351 and Codex 0.178.0 do them. Nobody signs in to anything: each account is made up, and
// nothing here reaches beyond this computer or opens a browser.
//
// A home (CLAUDE_CONFIG_DIR, else ~/.claude; CODEX_HOME) is scripted by files a test writes there:
//   - `fake-account.json`, else `.fake-account.json`: who is signed in, read at each question. The hidden one is where
//     Claude Code's own sign-in is, in a file an added account's setup doesn't bring (accounts/claudeSetup.ts). Claude Code's status says its fields as they are, over
//     those of a subscription: `email`, `orgId`, `orgName`, `subscriptionType`, or another `authMethod`. Codex's app-server
//     gives its `accountId` and `rateLimits` (`primary`, `secondary`: `usedPercent`, `windowDurationMins`, `resetsAt`).
//   - `fake-next-account.json`: whom a login there signs in, put in place of `fake-account.json` once it is taken.
//   - `fake-logout`: how a logout there goes wrong. `hang`: it answers nothing, still signed in; `fail`: exit 1, still signed
//     in; `kept`: exit 0, still signed in; `removed`: exit 1, signed out all the same.
//   - `fake-approved`: the one-time code was approved. It serves one login.
//   - in `fake-account.json`, `usage`: the lines Claude Code's `/usage` says of its limits, as written, under the line of its
//     plan (2.1.353). With none it says the plan alone, which Harness reads as no reading (lib/claudeUsage.ts).
//
// `accounts` in the wrapper's config, an object, keeps accounts: a home with no `fake-account.json` is signed out, and the
// logins and logouts work. Without it such a home is signed in, with no name, as every test written before accounts needs,
// and none of those commands is known. Its `ports` are Codex's login server's, in place of 1455 and 1457, and `endsAfterMs`
// how long a login, or a logout that hangs, stays before it ends by itself, in place of 60 s.
//
// The code every login takes is `fake-code`: in its redirect, beside the login's own `state`, or, typed into Claude Code's
// input as its code page shows one, `fake-code#<state>`. Any other is one the server refused.
import { spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const CODE = 'fake-code'
const CODEX_PORTS = [1455, 1457]
const ENDS_AFTER_MS = 60_000
const LOOK_MS = 50

const accountFile = (home) => join(home, 'fake-account.json')
const hiddenFile = (home) => join(home, '.fake-account.json')

/** Who is signed in to [home]; null when neither of its files is there. */
export function accountIn(home) {
  const file = [accountFile(home), hiddenFile(home)].find((each) => existsSync(each))
  return file ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/**
 * Runs [args] when they are a question about the account of [home], or a login or logout there. False: they are not, or
 * [home] has no account and the wrapper keeps none, and the fake goes on as it always did.
 */
export async function accountCommand(engine, args, home, accounts) {
  const account = accountIn(home)
  if (!account && !accounts) return false
  const asked = args.join(' ')
  if (engine === 'codex' && args[0] === 'app-server') {
    answerCodexApp(home)
    return true
  }
  if (asked === (engine === 'claude' ? 'auth status --json' : 'login status')) {
    sayStatus(engine, account)
    return true
  }
  const command = COMMANDS[engine][asked]
  if (!command) return false
  // Signed out by it, the home would read as signed in again.
  if (!accounts) throw new Error(`fake ${engine} ${asked}: the wrapper's config has no \`accounts\``)
  await command(home, accounts)
  return true
}

const COMMANDS = {
  claude: { 'auth login --claudeai': claudeLogin, 'auth logout': (home, accounts) => logout('claude', home, accounts) },
  codex: { login: codexLogin, 'login --device-auth': codexDeviceLogin, logout: (home, accounts) => logout('codex', home, accounts) },
}

/** Claude Code names the stored login's organization beside the one it uses: the same, unless the file says another. */
function sayStatus(engine, account) {
  if (engine === 'claude') {
    process.stdout.write(`${JSON.stringify(account
      ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', ...(account.orgId ? { storedLoginOrganizationUuid: account.orgId } : {}), ...account }
      : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' })}\n`)
  } else process.stderr.write(account ? 'Logged in using ChatGPT\n' : 'Not logged in\n')
  if (!account) process.exitCode = 1
}

/** `codex app-server` over stdio as lib/codexRateLimits.ts asks it: `initialize`, `account/read` and
 *  `account/rateLimits/read`, and no answer to anything else. It ends with its stdin. */
function answerCodexApp(home) {
  const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
  createInterface({ input: process.stdin }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message?.method === 'initialize') say({ id: message.id, result: { userAgent: 'codex/fake' } })
    const account = accountIn(home)
    if (message?.method === 'account/read') say({ id: message.id, result: { account: account ? { type: 'chatgpt', email: account.email ?? 'codex@example.invalid', planType: 'plus' } : null, requiresOpenaiAuth: true } })
    if (message?.method !== 'account/rateLimits/read') return
    say(account
      ? { id: message.id, result: { rateLimits: { limitId: 'codex', limitName: null, primary: null, secondary: null, ...account.rateLimits }, accountId: account.accountId ?? null } }
      : { id: message.id, error: { code: -32600, message: 'codex account authentication required to read rate limits' } })
  })
  process.stdin.on('end', () => process.exit(0))
}

/**
 * `claude -p /usage --output-format json`, as the usage service asks it (lib/claudeUsage.ts): no turn, and it ends at once.
 * Signed in, it says its plan and the limits [home]'s file names; signed out, the session's cost, as Claude Code does. Where
 * the wrapper keeps no accounts a home is signed in. [home]: null for one outside the test's root.
 */
export function answerClaudeUsage(home, accounts) {
  const account = home ? accountIn(home) : null
  const result = account || !accounts
    ? ['You are currently using your subscription to power your Claude Code usage', ...account?.usage?.length ? ['', ...account.usage] : []].join('\n')
    : 'Estimated cost:        $0.0000\nTotal duration (API):  0s\nTotal duration (wall): 0s\n'
      + 'Total code changes:    0 lines added, 0 lines removed\nUsage:                 0 input, 0 output, 0 cache read, 0 cache write'
  process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, result, local_command: 'usage' })}\n`)
}

async function logout(engine, home, accounts) {
  const file = join(home, 'fake-logout')
  const how = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  if (!['', 'hang', 'fail', 'kept', 'removed'].includes(how)) throw new Error(`fake ${engine} logout: no such way, ${how}`)
  if (how === 'hang') {
    endsByItself(home, accounts)
    return
  }
  const was = accountIn(home)
  if (how === '' || how === 'removed') signOut(home)
  if (how === 'fail' || how === 'removed') {
    process.stderr.write(engine === 'claude' ? 'Failed to log out.\n' : 'Error logging out: made up\n')
    process.exitCode = 1
  } else if (engine === 'claude') process.stdout.write('Successfully logged out from your Anthropic account.\n')
  else process.stderr.write(was ? 'Successfully logged out\n' : 'Not logged in\n')
}

const signOut = (home) => { for (const file of [accountFile(home), hiddenFile(home)]) rmSync(file, { force: true }) }

/** Written whole, as a status may read it meanwhile. */
function signIn(home) {
  const next = join(home, 'fake-next-account.json')
  if (!existsSync(next)) throw new Error('fake login: no fake-next-account.json says who signs in')
  const written = `${accountFile(home)}.${process.pid}`
  writeFileSync(written, readFileSync(next))
  renameSync(written, accountFile(home))
}

/**
 * Nobody may come, so none stays: it ends with 1 at its time, once its home is gone, and once what started it is. The last
 * is for npm's Codex, whose wrapper alone a SIGKILL ends: its child would go on holding the port the next test needs.
 */
function endsByItself(home, accounts, look = () => {}) {
  const parent = process.ppid
  setTimeout(() => process.exit(1), accounts.endsAfterMs ?? ENDS_AFTER_MS)
  setInterval(() => {
    if (process.ppid !== parent || !existsSync(home)) process.exit(1)
    look()
  }, LOOK_MS)
}

/** Listens on 127.0.0.1 at the first of [ports] nothing holds. Null: each is taken. */
async function listenOn(server, ports) {
  for (const port of ports) {
    const listens = await new Promise((resolve, reject) => {
      const failed = (error) => error.code === 'EADDRINUSE' ? resolve(false) : reject(error)
      server.once('error', failed)
      server.listen(port, '127.0.0.1', () => { server.off('error', failed); resolve(true) })
    })
    if (listens) return server.address().port
  }
  return null
}

/** Answers [response] and, with an [exit] code, ends once that has gone out. */
function answer(response, status, text, exit) {
  response.writeHead(status, { 'content-type': 'text/plain', connection: 'close' })
  response.end(text, () => { if (exit !== undefined) process.exit(exit) })
}

const secret = () => randomBytes(32).toString('base64url')

/** [host]'s sign-in page for [client], returning to [redirect]. */
const pageOf = (host, client, redirect, state, rest) => `${host}/oauth/authorize?${new URLSearchParams({
  client_id: client, response_type: 'code', redirect_uri: redirect, code_challenge: secret(), code_challenge_method: 'S256', state, ...rest,
})}`

/**
 * `claude auth login --claudeai` (2.1.347 and later, online): it hands BROWSER its `localhost` page, prints an opaque one for a
 * browser elsewhere, and is done by the redirect of the one or the code of the other. The account there is stays until then.
 * The real one answers its redirect with a page of Anthropic's; this one with words of its own, so that no test goes there.
 */
async function claudeLogin(home, accounts) {
  // As Claude Code makes its folder where there is none yet.
  mkdirSync(home, { recursive: true })
  const state = secret()
  const finish = (code, given) => {
    if (code !== CODE || given !== state) return false
    signIn(home)
    process.stdout.write('Login successful.\n')
    return true
  }
  const refused = () => process.stderr.write("Login failed: That code wasn't accepted.\n")
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname !== '/callback') return answer(response, 404, 'Not found')
    if (finish(url.searchParams.get('code'), url.searchParams.get('state'))) return answer(response, 200, 'Signed in.', 0)
    refused()
    answer(response, 400, 'Not signed in.', 1)
  })
  const port = await listenOn(server, [0])
  endsByItself(home, accounts)
  createInterface({ input: process.stdin }).on('line', (line) => {
    const took = finish(...line.trim().split('#'))
    if (!took) refused()
    process.exit(took ? 0 : 1)
  })
  openBrowser(pageOf('https://claude.com/cai', '9d1c250a-e61b-44d9-88ed-5944d1962f5e', `http://localhost:${port}/callback`, state,
    { code: 'true', scope: 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload' }))
  process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit: "
    + `https://claude.ai/oauth/authorize?z-${secret()}\nPaste code here if prompted > `)
}

/** BROWSER run with [page], and with none set nothing: the real one then opens the person's own. On Windows as Claude Code's
 *  npm builds run it (execa's cross-spawn): cmd.exe, each part caret-escaped, the page in quotes of its own. */
function openBrowser(page) {
  const browser = process.env.BROWSER
  if (!browser) return
  const options = { stdio: 'ignore', windowsHide: true }
  const meta = /([()\][%!^"`<>&|;, *?])/g
  const child = process.platform === 'win32'
    ? spawn(process.env.ComSpec, ['/d', '/s', '/c', `"${browser.replace(meta, '^$1')} ${`"\\"${page}\\""`.replace(meta, '^$1')}"`], { ...options, windowsVerbatimArguments: true })
    : spawn(browser, [page], options)
  child.on('error', () => { /* its printed page is there all the same */ })
}

/**
 * `codex login`: it signs the home out, prints its `localhost` page and waits for the redirect on 1455, or on 1457 when that
 * is taken. A redirect with another `state` is refused and it waits on; a good one is sent to its own `/success`, and it ends
 * once a browser opens that. The real one first asks a login that holds 1455 to end: this one asks nothing of it, as it may
 * be the person's own. Nor does it open a browser, as the real one does on macOS and Windows.
 */
async function codexLogin(home, accounts) {
  signOut(home)
  const state = secret(), ports = accounts.ports ?? CODEX_PORTS
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname === '/success' && accountIn(home)) {
      process.stderr.write('Successfully logged in\n')
      return answer(response, 200, 'Signed in.', 0)
    }
    if (url.pathname !== '/auth/callback') return answer(response, 404, 'Not Found')
    if (url.searchParams.get('state') !== state) return answer(response, 400, 'State mismatch')
    if (url.searchParams.get('code') !== CODE) {
      process.stderr.write('Error logging in: the code was refused\n')
      return answer(response, 400, 'Not signed in.', 1)
    }
    signIn(home)
    response.writeHead(302, { location: `http://localhost:${port}/success`, connection: 'close' }).end()
  })
  const port = await listenOn(server, ports)
  if (port === null) {
    process.stderr.write(`Error logging in: Port 127.0.0.1:${ports.at(-1)} is already in use\n`)
    process.exitCode = 1
    return
  }
  endsByItself(home, accounts)
  const page = pageOf('https://auth.openai.com', 'app_EMoamEEZ73f0CkXaXp7hrann', `http://localhost:${port}/auth/callback`, state,
    { scope: 'openid profile email offline_access', id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'codex_cli_rs' })
  process.stderr.write(`Starting local login server on http://localhost:${port}.\nIf your browser did not open, navigate to this URL to `
    + `authenticate:\n\n${page}\n\nOn a remote or headless machine? Use \`codex login --device-auth\` instead.\n`)
}

const BLUE = '\x1b[94m', GRAY = '\x1b[90m', RESET = '\x1b[0m'

/** `codex login --device-auth` as 0.178.0 prints it: signed out first, a page that is the same for everyone and a code of 4 and
 *  5 letters and digits, and done once the person entered it there (`fake-approved`). */
async function codexDeviceLogin(home, accounts) {
  signOut(home)
  const letters = (count) => Array.from({ length: count }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'[randomInt(34)]).join('')
  const approved = join(home, 'fake-approved')
  endsByItself(home, accounts, () => {
    if (!existsSync(approved)) return
    rmSync(approved)
    signIn(home)
    process.stderr.write('Successfully logged in\n')
    process.exit(0)
  })
  process.stdout.write(`\nWelcome to Codex [v${GRAY}0.178.0${RESET}]\n${GRAY}OpenAI's command-line coding agent${RESET}\n\n`
    + 'Follow these steps to sign in with ChatGPT using device code authorization:\n\n'
    + `1. Open this link in your browser and sign in to your account\n   ${BLUE}https://auth.openai.com/codex/device${RESET}\n\n`
    + `2. Enter this one-time code ${GRAY}(expires in 15 minutes)${RESET}\n   ${BLUE}${letters(4)}-${letters(5)}${RESET}\n\n`
    + `${GRAY}Continue only if you started this login in Codex. If a website or another person gave you this code, cancel.${RESET}\n`)
}
