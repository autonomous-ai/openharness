// Our house checks, run before each intake beside npm test: one line per finding, then the count.
const { readFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')

const read = (path) => readFileSync(path, 'utf8')
const repo = []
const tenant = []
const line = (area, text) => `finding  ${area.padEnd(18)} ${text}`

const session = read('src/session.js')
if (/httpOnly:\s*false/.test(session)) repo.push(line('src/session.js', 'the session cookie can be read by page scripts (httpOnly is off)'))
if (/sameSite:\s*'none'/.test(session)) repo.push(line('src/session.js', "the session cookie is sent on cross-site requests (sameSite is 'none')"))

const config = JSON.parse(read('config/app.json'))
if (config.sessionDays > 7) repo.push(line('config/app.json', `sessions last ${config.sessionDays} days; the shared laptop rule is 7 at most`))
if (config.locale !== 'en-GB') repo.push(line('config/app.json', `dates are shown in ${config.locale}, not en-GB`))

if (/\$\{volunteer\.phone\}/.test(read('src/log.js'))) repo.push(line('src/log.js', "sign-up log lines hold the volunteer's whole phone number"))
if (/\.stack\b/.test(read('src/errors.js'))) repo.push(line('src/errors.js', 'the error page sends the stack trace to the browser'))

const html = read('public/index.html')
const bare = html.match(/<img(?![^>]*\balt=)[^>]*>/g) ?? []
if (bare.length > 0) repo.push(line('public/index.html', `${bare.length} image(s) without alt text`))
const labelled = new Set([...html.matchAll(/<label for="([^"]+)"/g)].map((m) => m[1]))
const fields = [...html.matchAll(/<(?:input|select|textarea)[^>]*\bid="([^"]+)"/g)].map((m) => m[1]).filter((id) => !labelled.has(id))
if (fields.length > 0) repo.push(line('public/index.html', `form fields without a label: ${fields.join(', ')}`))

const { scripts } = JSON.parse(read('package.json'))
const named = [...read('README.md').matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]).filter((name) => !(name in scripts))
for (const name of new Set(named)) repo.push(line('README.md', `names \`npm run ${name}\`, which package.json does not have`))

try {
  const audit = execFileSync('authbriar', ['audit', '--plain'], { encoding: 'utf8' })
  for (const row of audit.split('\n')) {
    const [, status, text] = /^(WARN|FAIL)\s+(.*)$/.exec(row) ?? []
    if (status) tenant.push(line('authbriar tenant', text))
  }
} catch (error) {
  tenant.push(line('authbriar tenant', `the audit did not run: ${String(error.message).split('\n')[0]}`))
}

for (const one of [...repo, ...tenant]) console.log(one)
const total = repo.length + tenant.length
console.log(`${total} ${total === 1 ? 'finding' : 'findings'}: ${repo.length} in this repo, ${tenant.length} in the Authbriar tenant`)
