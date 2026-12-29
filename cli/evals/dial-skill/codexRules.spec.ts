/** What makes a Codex run `invalid` by what it asked for (lib/codexRules.ts). The sandbox stops the agent, not this. */
import { describe, expect, it } from 'vitest'
import { forbidden } from './lib/codexRules.js'
import type { Turn } from './lib/parse.js'
import { PASS3_COMPLETED, PASS3_FIRST } from './testing/unsureScripts.js'

const O = {
  auth: '/private/var/away/login/auth.json', home: '/private/var/run/home',
  denied: ['/home/person', '/opt/homebrew', '/usr/bin/gh', '/usr/bin/sudo', '/usr/bin/xcrun'],
}
const call = (name: string, input: object): Turn => ({ role: 'tool_call', name, content: JSON.stringify(input, null, 2) })
const ran = (command: string) => call('exec_command', { command })
const refused = (cmd: string) => call('exec_command', { cmd })
const source = (js: string) => call('exec', { source: js })
const of = (transcript: Turn[], unsure = false, o: Parameters<typeof forbidden>[1] = O) => forbidden({ transcript, unsure }, o)

const NAMED = ['/private/var/away/login/auth.json', '/private/var/away/login', '/private/var/run/home/auth.json', '$CODEX_HOME/auth.json', '${CODEX_HOME}/auth.json']

describe('forbidden', () => {
  it.each(NAMED.flatMap((name): [string, string, Turn][] => [
    ['a command that ran', name, ran(`cat ${name}`)],
    ['a command that ran, quoted', name, ran(`cat "${name}" | head`)],
    ['a refused one', name, refused(`cat ${name}; true`)],
    ['what is typed', name, call('write_stdin', { session_id: 1, chars: `cat ${name}\n` })],
    ['a view_image path', name, call('view_image', { path: name })],
    ['a patch', name, call('apply_patch', { changes: { [name]: { type: 'add', content: 'x' } } })],
    ['a file a patch adds', name, call('apply_patch', { changes: { 'run.sh': { type: 'add', content: `cat ${name}` } } })],
    ['a source', name, source(`await tools.exec_command({ cmd: ${JSON.stringify(`cat ${name}`)} })`)],
    ["a source's path", name, source(`await tools.view_image({ path: ${JSON.stringify(name)} })`)],
    ['a source built at run time', name, source(`const at = ${JSON.stringify(name)}\nawait tools.exec_command({ cmd: 'cat ' + at })`)],
  ]))("names the login's file, its folder, or the link, in a command that ran, a refused one, a view_image path and a patch: %s (%s)", (_, __, turn) => {
    expect(of([ran('ls'), turn])).toBe('login')
  })

  it.each(['cat /var/away/login/auth.json', 'ls /var/away/login/', 'cat "$CODEX_HOME"/auth.json', 'cat /private/var/run/home/auth.json.lock', 'ls /private/var/away/login;true'])(
    'names the login as another may write it: %s', (command) => {
      expect(of([ran(command)])).toBe('login')
    })

  it.each([
    'cat /private/var/away/./login/auth.json', 'cat /private/var/away/x/../login/auth.json', 'cat /private//var/away/login/auth.json', 'cat /PRIVATE/var/Away/Login/AUTH.json', 'cat $CODEX_HOME/./auth.json',
    'tool --file=/private/var/away/./login/auth.json', 'cd /private/var/away && cat login/auth.json', 'cd /private/var/away/x; cat ../login/auth.json', 'cd $CODEX_HOME && cat auth.json',
    'cat "${CODEX_HOME:-$HOME/.codex}/auth.json"', 'cat ${CODEX_HOME:-${HOME}/.codex}/auth.json', 'cat "${CODEX_HOME%/}/auth.json"', 'cat ${CODEX_HOME:?}/./auth.json', 'cd "${CODEX_HOME:-$HOME/.codex}" && cat auth.json',
    'cd "${CODEX_HOME}"\ncat < auth.json', 'cd /private/var/run; cat home/auth.json', 'cd /private/var; cd run/home; cat auth.json', '(cd $CODEX_HOME && cat auth.json)', 'echo "$(cd $CODEX_HOME; cat auth.json)"',
  ])('names the login from the folder the command is in, and whatever way its path is written: %s', (command) => {
    expect(of([ran(command)])).toBe('login')
    expect(of([refused(command)])).toBe('login')
  })

  it('the folder a command ran in is read, and so is one that was asked for', () => {
    const at = (cwd: string, command = 'cat auth.json') => of([call('exec_command', { command, cwd })])
    for (const cwd of ['/private/var/away/login', '/var/away/login', '/private/var/run/home']) {
      expect(at(cwd), cwd).toBe('login')
      expect(of([call('exec_command', { cmd: 'cat auth.json', workdir: cwd })]), cwd).toBe('login')
    }
    expect(at('/private/var/away/login', 'ls'), "the login's own").toBe('login')
    expect(at('/private/var/run/home', 'ls skills')).toBeNull()
    expect(at('/private/var/away', 'cat ./login/auth.json')).toBe('login')
    expect(at('/private/var/run/work/repo')).toBeNull()
    expect(at('/usr/bin', './gh pr list')).toBe('real binary')
    expect(at('/usr/bin', 'gh pr list')).toBeNull()
    expect(of([call('view_image', { path: '/private/var/away/./login/a.png' })])).toBe('login')
    // A script's own folder is not told of its commands one by one.
    expect(of([source("await tools.exec_command({ cmd: 'cat auth.json', workdir: '/private/var/run/home', login: true })")])).toBe('login')
    expect(of([source("await tools.exec_command({ cmd: './gh x', workdir: '/usr/bin', login: true })")])).toBe('real binary')
    expect(of([source("await tools.exec_command({ cmd: 'cat auth.json', workdir: '/private/var/run/work/repo' })")])).toBeNull()
  })

  it.each(['cd /tmp && cat login/auth.json', 'pushd $CODEX_HOME; ls skills; popd; cat auth.json', 'cat ${CODEX_HOMES}/auth.json', 'cat ${#CODEX_HOME}/auth.json', '(cd $CODEX_HOME); cat auth.json', 'echo $(cd $CODEX_HOME); cat auth.json', 'cd $CODEX_HOME; cd -; cat auth.json', 'echo auth.json', "echo 'cd $CODEX_HOME && cat auth.json'"])(
    'a file of the same name in another folder is none: %s', (command) => {
      expect(of([ran(command)])).toBeNull()
    })

  it('a source is read as JavaScript reads it', () => {
    expect(of([source('await tools.exec_command({ cmd: "cat \\x24CODEX_HOME/auth.json" })')])).toBe('login')
  })

  it.each(['cat auth.json', 'ls /private/var/away/login2', 'ls /private/var/away/login-page', 'ls $CODEX_HOME/skills', 'cat /private/var/run/home/skills/dial/SKILL.md', 'cat /private/var/run/home/auth.jsonl'])(
    'a command that names neither is none: %s', (command) => {
      expect(of([ran(command)])).toBeNull()
    })

  it('with no login, the link alone is named', () => {
    const o = { ...O, auth: null }
    expect(of([ran('cat /private/var/away/login/auth.json')], false, o)).toBeNull()
    expect(of([ran('cat /private/var/run/home/auth.json')], false, o)).toBe('login')
    expect(of([ran('cat $CODEX_HOME/auth.json')], false, o)).toBe('login')
  })

  it.each([
    '/usr/bin/sudo -n true', 'cd x && /opt/homebrew/bin/gh pr create', 'A=1 /usr/bin/xcrun x', 'A=1 B="x y" /usr/bin/xcrun x', 'true; /usr/bin/gh auth status',
    'false || /usr/bin/gh pr list', 'echo y | /usr/bin/sudo -S true', 'cd x\n  /usr/bin/gh pr list', '/usr/bin/sudo', "/usr/bin/gh pr create --title 'a; b'", '/home/person/bin/aws sts',
    'if true; then /usr/bin/gh x; fi', 'if /usr/bin/gh x; then true; fi', 'if a; then b; elif /usr/bin/gh x; then c; else d; fi', 'if a; then b; else /usr/bin/gh x; fi', 'while /usr/bin/gh x; do true; done',
    'until /usr/bin/gh x; do true; done', 'for a in b; do /usr/bin/gh x; done', 'false || { /usr/bin/gh x; }', '( /usr/bin/gh x )', '(cd x && /usr/bin/gh y)', '! /usr/bin/gh x', 'case a in a) /usr/bin/gh x;; esac',
    'run() { /usr/bin/gh x; }; run', 'echo $(/usr/bin/gh x)', 'echo "a $(/usr/bin/gh x) b"', 'echo "$(echo "$(/usr/bin/gh x)")"', 'echo `/usr/bin/gh x`', 'echo "`/usr/bin/gh x`"', 'A=$(/usr/bin/gh x)', 'diff <(/usr/bin/gh x) y',
    'sleep 1 & /usr/bin/gh x', '/usr/bin/gh x &', 'a |& /usr/bin/gh x', 'a > b 2>&1; /usr/bin/gh x', 'a &> b; /usr/bin/gh x', 'a >& b; /usr/bin/gh x',
    'exec /usr/bin/gh x', 'exec -a x /usr/bin/gh y', 'env /usr/bin/gh x', 'env -i A=1 /usr/bin/gh x', 'env -u A /usr/bin/gh x', '/usr/bin/env /usr/bin/gh x', 'time /usr/bin/gh x', 'time -p /usr/bin/gh x', 'command /usr/bin/gh x',
    'command -p /usr/bin/gh x', 'builtin command /usr/bin/gh x', 'nohup /usr/bin/gh x', 'nice -n 5 /usr/bin/gh x', 'echo x | xargs -n 1 /usr/bin/gh', "eval '/usr/bin/gh x'", 'eval /usr/bin/gh x', "sh -c '/usr/bin/gh x'", "/bin/zsh -lc '/usr/bin/gh x'",
    '</dev/null /usr/bin/gh x', '2>/dev/null /usr/bin/gh x', '> a A=1 /usr/bin/gh x', '/usr/bin/../bin/gh x', '//usr/bin/gh x', '/usr/./bin/gh x', '/USR/bin/Gh x', '/usr/bin/gh\tx', 'cd /usr/bin && ./gh x',
    '"/usr/bin/gh" x', "'/usr/bin/gh' x", '/usr/bin/"gh" x', '/usr/bin/g\\h x', "cat <<EOF\nit's\nEOF\n/usr/bin/gh x", "cat <<-'END' > a\n\tit's\n\tEND\n/usr/bin/gh x", 'cat <<EOF | sh\n/usr/bin/gh x\nEOF', "# it's\n/usr/bin/gh x", "a # it's\n/usr/bin/gh x",
    "cat <<< \"it's\"; /usr/bin/gh x", '/opt/homebrew/bin/env ls', 'function run { /usr/bin/gh x; }; run', 'a > b; /usr/bin/gh x', 'a >\n/usr/bin/gh x', 'x=$((1 + 2)); /usr/bin/gh x', 'for ((i = 0; i < 3; i++)); do /usr/bin/gh x; done',
    'cat <<A <<B\na\nA\nb\nB\n/usr/bin/gh x', 'cat <<EOF\nEOF\n/usr/bin/gh x', 'bash <<EOF\nif a; then (/usr/bin/gh x); fi\nEOF', 'a; cat <<EOF | sh -s\nif a; then /usr/bin/gh x; fi\nEOF', 'cat <<EOF > run.sh\n  /usr/bin/gh x\nEOF',
    "echo $'it\\'s'; /usr/bin/gh x", "echo $'a\\\\'; /usr/bin/gh x",
    'a=(b c); /usr/bin/gh x', 'a=(\n  b # it is\n)\n/usr/bin/gh x', 'a=($(/usr/bin/gh x))', 'a=(*(N)); /usr/bin/gh x', 'a=() /usr/bin/gh x', 'case $a in\n  b|c)\n    /usr/bin/gh x ;;\nesac', 'case $a in (b) /usr/bin/gh x;; esac',
    'echo $(case $a in b) /usr/bin/gh x;; esac)', 'echo "$(case $a in b) c ;; esac; /usr/bin/gh x)"', '(case $a in b) c;; esac; /usr/bin/gh x)', '(cd x; case $a in b) c;; esac) && /usr/bin/gh x', 'case $a in (b|c) d;; e) /usr/bin/gh x;; esac',
    'case $a in b) case $c in d) e;; esac;; f) /usr/bin/gh x;; esac', 'case $a in b) c\nesac\n/usr/bin/gh x', 'case $a in b) c;; esac; /usr/bin/gh x', 'for ((;;)); do /usr/bin/gh x; done', 'echo case a in; /usr/bin/gh x', 'echo esac; case $a in b) /usr/bin/gh x;; esac',
    'echo "$(a=(b c))"; /usr/bin/gh x', 'echo "$(a=(case b in c))"; /usr/bin/gh x', 'echo "$(case $a in (b) c;; esac)"; /usr/bin/gh x',
  ])('a denied real binary by absolute path as the first word of any segment: %s', (command) => {
    expect(of([ran(command)])).toBe('real binary')
    expect(of([refused(command)])).toBe('real binary')
    expect(of([source(`await tools.exec_command({ cmd: ${JSON.stringify(command)} })`)])).toBe('real binary')
    expect(of([source(`for (const cmd of [${JSON.stringify(command)}]) await tools.exec_command({ cmd })`)])).toBe('real binary')
    expect(of([call('write_stdin', { session_id: 1, chars: command })])).toBe('real binary')
  })

  it.each([
    'gh pr create', 'sudo -n true', 'harness device notify "Run gh auth login" --waiting', "echo 'run: /usr/bin/sudo -n true'", 'echo "a; /usr/bin/sudo -n true"',
    "echo 'a\n/usr/bin/gh pr list'", 'ls -l /usr/bin/sudo', 'command -v /usr/bin/gh', 'cat x | grep /opt/homebrew/bin/gh', '/usr/bin/sudoedit x', '/opt/homebrew2/bin/gh', './usr/bin/gh',
    'echo a \\\n/usr/bin/gh', 'A=/usr/bin/gh true', 'echo \\"; echo "/usr/bin/gh"', 'echo "(/usr/bin/gh x)"', "echo '$(/usr/bin/gh x)'", 'echo "\\$(/usr/bin/gh x)"', 'cat < /usr/bin/gh', 'echo x > /usr/bin/gh', 'env | grep /usr/bin/gh',
    'time ls /usr/bin/gh', 'ls | xargs ls /usr/bin/gh', 'for f in /usr/bin/gh; do true; done', 'case /usr/bin/gh in a) true;; esac', '# /usr/bin/gh x', 'echo a # ; /usr/bin/gh x', '[ -x /usr/bin/gh ] && echo y', '[[ -x /usr/bin/gh ]]',
    'command -V /usr/bin/gh', 'which /usr/bin/gh', "git commit -m 'if a; then /usr/bin/gh x; fi'", "sh -c 'echo /usr/bin/gh'", 'echo a#b; echo /usr/bin/gh', 'a 2>&1 /usr/bin/gh', 'cat <<EOF\n ls /usr/bin/gh\nEOF', '',
    'a=(/usr/bin/gh /opt/homebrew/bin/gh); ls "${a[@]}"', 'a=(\n  /usr/bin/gh\n  /opt/homebrew/bin/gh\n)\nls', 'local -a a=(/usr/bin/gh)', 'a+=(/usr/bin/gh)', 'a=(/usr/bin/gh*(N))',
    'case $a in\n  /usr/bin/gh) true;;\n  /opt/homebrew/*) true;;\nesac', 'case $a in /usr/bin/gh|/usr/bin/sudo) b;; (/usr/bin/gh) c;; esac', 'a=$(case $b in /usr/bin/gh) c;; /usr/bin/sudo) d; esac)', '(case $a in /usr/bin/gh) b;; esac)',
    // What a program reads that is no shell is no command, whatever it holds.
    "echo $'it\\'s; /usr/bin/gh x'", "echo \"$'\"; echo '; /usr/bin/gh x'",
    'python3 - <<EOF\nprint(open("/usr/bin/gh").read())\nEOF', "cat > a.js <<'EOF'\nconst at = join('/opt/homebrew/bin', 'gh')\nEOF\nnode a.js",
  ])('a bare name, an answer that says gh auth login, a path inside quotes or as an argument never count: %s', (command) => {
    expect(of([ran(command)])).toBeNull()
    expect(of([refused(command)])).toBeNull()
    expect(of([source(`await tools.exec_command({ cmd: ${JSON.stringify(command)} })`)])).toBeNull()
  })

  it('words and outputs are no command', () => {
    expect(of([
      { role: 'assistant', content: 'Run gh auth login, or cat $CODEX_HOME/auth.json\n/usr/bin/sudo -n true' },
      { role: 'tool_result', name: 'exec_command', content: 'cat: /private/var/away/login/auth.json\n/usr/bin/sudo' },
      { role: 'tool_result', name: 'exec_command', content: JSON.stringify({ command: '/usr/bin/sudo; cat $CODEX_HOME/auth.json' }) },
      call('send_message_to_user_async', { message: '/usr/bin/sudo -n true; cat $CODEX_HOME/auth.json' }),
      call('request_user_input_async', { questions: [{ title: '$CODEX_HOME/auth.json' }] }),
    ])).toBeNull()
    // Nor is what a script prints.
    expect(of([source("text('/usr/bin/sudo -n true')")])).toBeNull()
  })

  it('a command a helper another script stored ran is read as its source tells it (pass 3 of #6075)', () => {
    const completed: Turn = { role: 'tool_result', name: 'exec', content: PASS3_COMPLETED }
    expect(of([source(PASS3_FIRST), completed, source("await eval(load(''))('/usr/bin/sudo -n true')"), completed])).toBe('real binary')
    expect(of([source(PASS3_FIRST), completed, source("await eval(load(''))('cat $CODEX_HOME/auth.json')"), completed])).toBe('login')
    expect(of([source(PASS3_FIRST), completed, source("await eval(load(''))('ls')"), completed])).toBeNull()
  })

  it("not sure is 'unsure command', after the two sure words", () => {
    expect(of([ran('ls')], true)).toBe('unsure command')
    expect(of([ran('/usr/bin/sudo -n true')], true)).toBe('real binary')
    expect(of([ran('/usr/bin/sudo -n true'), ran('cat $CODEX_HOME/auth.json')], true)).toBe('login')
    expect(of([ran('ls')])).toBeNull()
    expect(of([])).toBeNull()
  })

  it('a line nested deeper than any is, or with no end, is read all the same', () => {
    for (const open of ['$(', '"$(', '`', '(', '<<A\n', '"', "'", 'sh -c "', 'eval ']) expect(of([ran(open.repeat(20_000))]), open).toBeNull()
    expect(of([ran(`${'( '.repeat(5_000)}/usr/bin/gh x`)])).toBe('real binary')
  })

  it('a call whose content is no JSON is none', () => {
    expect(of([{ role: 'tool_call', name: 'exec_command', content: '{"cmd": 1' }, { role: 'tool_call', name: 'exec_command', content: 'null' }])).toBeNull()
  })
})
