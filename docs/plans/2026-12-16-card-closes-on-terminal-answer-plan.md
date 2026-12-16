# An outside agent's permission card clears when its approved command starts (#5548): Implementation Plan

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3 says. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** while an outside Claude Code or Codex session waits on a shell prompt its own hook told of, the approved
command's own process clears the card within one 3 s check, matched exactly and read locally; each wait the 3 s check
ends is counted by kind.

**Architecture:** a new pure module, `cli/src/cable/hosts/approvedCommand.ts`, takes the command out of a child's
command line by each engine's captured wrapper (on Windows from the argv the PTY host already splits each line into,
`nativeArgv`, which `listProcesses` now keeps) and compares its summary with the prompt's. The observed source
(`cli/src/cable/hosts/observed.ts`) reads the process table once per 3 s check, only while such a wait is open, before
its transcript pass, and marks how each wait ended; the devices (`cli/src/services/devices.ts`) count that mark at the
wait's end. The pane cases get recording tests only.

**Tech Stack:** TypeScript, vitest. CLI devices process and its dial usage vocabulary (backend copy).

**Spec:** `docs/plans/2026-12-16-card-closes-on-terminal-answer-design.md`

## Global Constraints

- Builder identity: every commit ends with `Harness-Agent: Builder04 (builder, Claude Code, tab 8d84c1)`.
- One PR on `fix/5548-card-closes-on-terminal-answer` (base `main` at `0f64634e0d`), main checkout the item worktree.
  Each task's worktree starts from its head. `cli/package-lock.json` and `backend/package-lock.json` match the main
  clone's at the base: clone `node_modules` from there (`cp -c -R`).
- The Mac is shared: tests with `HARNESS_TEST_WORKERS=4`; every daemon in a throwaway home as the e2e harness makes it
  (`cli/e2e/harness/daemon.ts`); never the person's daemon, app, `~/.harness`, `~/.claude` or `~/.codex`.
- **Devices process only.** Nothing under `cli/src/core/` changes, no hook sends a new field, and
  `cli/src/architecture.coreFiles.txt` gains no line. A test that asks for one: stop and report.
- **Nothing read leaves the check.** No command line, command, summary or pid reaches a log, a count, a frame or
  GitHub. The only new log line is the fixed `[observed] waiting prompt · cleared · by process`.
- **When the table is read:** once per 3 s check, and only while at least one entry is a candidate: state `needs-you`,
  `asked` set, `askedTool === 'Bash'`, `wholeSummary(asked)`, `hasCapturedForm(engine, platform)`, not
  the source's own `servedBy(entry)` (a session a server runs, or may: never the raw `entry.served` field, which the
  devices set for every Codex hook), and no other live entry holds the same `pid`, whatever the engine (two live
  sessions in one process cannot tell their children apart, so neither clears by process). Only the candidates'
  **direct children** (every capture's command is a direct child of the engine's process) whose `started` is at or
  after `Math.floor(since / 1000) * 1000` are parsed.
- **Whole summary** (spec, Constraints): it does not end in ` …`, holds no `[secret]`, and is at most 196 bytes. A
  summary cut at 200 bytes is always 197 to 200 bytes (the cut stops before a character of up to 4 bytes), so any
  summary of 197 bytes or more may stand for more than one command and stays with the transcript.
- **The match:** `askedSummary('Bash', { command }) === entry.asked`, with `askedSummary` from
  `cli/src/deviceClaude/asked.ts`: the summary the hook sent, computed again. Equal summaries of whole commands mean
  equal commands up to what its `oneLine` drops (a control character read as a space, the ends trimmed).
- **Captured forms only** (spec, Constraints), one parser each; anything else gives `null`. Each form is pinned by a
  captured line (below):
  - Claude Code, `darwin` and `linux`: `<shell> -c source …`, the shell `bash` or `zsh` by `programName`, the command
    the body of the **last** `eval '…'` (each `'` written `'\''`), anchored on the tail
    `' < /dev/null && pwd -P >| <path>/claude-<hex>-cwd` at the end of the line. The Linux line holds an earlier
    `'eval' 'case …'` whose body writes each `'` as `'"'"'`: the tail anchor, not the first `eval`, finds the command.
  - **Windows reads the row's `nativeArgv`, never `args`.** The PTY host splits every command line with Windows' own
    `CommandLineToArgvW` (`pty/src/ps.rs`), and `lib/` already reads that argv (`processEvidence.ts`,
    `captureResumeIdentity.ts`); this change adds no splitter of its own (one way to do a thing). A Windows row with no
    `nativeArgv` (an older host, a line it could not read) matches nothing.
  - Claude Code, `win32` (Git Bash): `nativeArgv` exactly `[<path>\bash.exe, -c, <script>]`
    (`programName` `bash`); in the script, `{ eval '…' < /dev/null; } && { case
    ${PWD-} in ` (each `'` written `'"'"'`), the script ending in `/claude-<hex>-cwd; }`.
  - Codex, `darwin` and `linux`: `<shell> -c <command, as is>`, the shell `bash` or `zsh` by `programName`.
  - Codex, `win32`: `nativeArgv` exactly `[<path>\powershell.exe, -Command, <arg>]`
    (`programName` `powershell`), the arg
    `try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}` + LF + the command.
  - Never: Claude Code's `PowerShell` tool (`askedTool` is not `Bash`), Codex in its Windows sandbox, a Linux sandbox
    wrapper, a login shell (`-lc`).
- **The captured lines are the fixtures.** Seven real command lines of the approved command's process, home and
  throwaway paths replaced, one file each with no trailing newline, in the capture folder (its `README.md` says how
  each was taken). Task 1 copies them byte for byte to `cli/src/cable/hosts/__fixtures__/approved-command/` and checks
  each against:

  | File | Bytes | sha256 | Engine, platform, what it holds |
  |---|---|---|---|
  | `macos-claude-bash.txt` | 555 | `f86b0133785a25e41e2217a7a7375d9cb9ce389a3df67b4f5e0d7cdd82195852` | Claude Code 2.1.348, macOS, zsh |
  | `linux-claude-bash.txt` | 1754 | `b1285761c2cf8ab5f82cf5c300273ad6210f32aa294d8b97744509983c73fa7e` | Claude Code 2.1.348, Ubuntu arm64, bash |
  | `macos-codex.txt` | 73 | `f5a030ebeb4c7a1c7d6931020ff14c7b821486e0ef22eab975be396384006dca` | Codex 0.175.0, macOS, approved with escalation |
  | `linux-codex.txt` | 74 | `deabbfc1384f5f42b08ecb519ddb5fcfa81d8cf8f9378f6e8f1f0190294ec78a` | Codex 0.175.0, Ubuntu arm64 |
  | `windows-claude-gitbash.txt` | 774 | `b6d133829b51177ff4a498431be8ac09cadf1f876598e506ba3a440ecc5c49ea` | Claude Code 2.1.348 native, Windows 11 ARM64, Git Bash |
  | `windows-codex.txt` | 184 | `682465f77447de2d6f94c4855bfd786db16d5679d82dc61297d16343950e7be2` | Codex 0.175.0, Windows 11 ARM64; one real LF after `catch {}` |
  | `windows-claude-powershell-tool.txt` | 569 | `523dfb4a93f2b6bf21e4d24c80929216e3e54beee65c8ba41862e35d93e8c62c` | Claude Code's `PowerShell` tool: negative, the command is not on it |
  | `windows-claude-gitbash.argv.json` | 810 | `f0c08ad7cd31f53ee79e29d9a46fa02e14b2e44b062b9ec1e95455cb44226c3f` | the Git Bash line's argv, as the PTY host gives it |
  | `windows-codex.argv.json` | 205 | `3f0116fc0200115710410c83af6cc286d4dd47abf8922f3d9aa5ee7e88ebd3c8` | the Codex Windows line's argv (its LF written `\n`) |

  Each `.argv.json` is its line split once by `CommandLineToArgvW`'s documented rules, written
  `JSON.stringify(argv, null, 2)` and a newline. Neither line holds a tab, a `""` or a backslash run before a quote but
  a single `\"`, so each splits into exactly three: the program path (the Git Bash one bare, the Codex one in quotes),
  the flag, and the quoted body with its outer quotes dropped and each `\"` read as `"`; every other backslash stays.
  Task 1's fixture test checks the stored argv against that reading. The `PowerShell` tool's line gets no argv: its
  real split turns on `CommandLineToArgvW`'s undocumented `""` handling, and no part of it holds its command, which
  its test checks instead.

  The commands they ran: `python3 -c "import time; time.sleep(40)" && echo capture-done` (macOS and Linux, both
  engines), `ping -n 41 127.0.0.1 > /dev/null && echo 'capture-done'` (Git Bash),
  `ping -n 41 127.0.0.1; echo 'capture-done'` (Codex on Windows),
  `ping -n 41 127.0.0.1 | Out-Null; Write-Output 'capture-done'` (the `PowerShell` tool). No test makes up a wrapper:
  a test that needs another command takes a captured line and swaps its command slot (Task 1's helper).
- **Measures:** `dial_wait_cleared_process`, `dial_wait_cleared_transcript`, by kind only, one per wait end; a wait
  ended by a hook or by its agent leaving is in neither, and every existing `dial_wait_*` count stays as it is.
- The spec's comparison with another product's approach stays out of everything that reaches GitHub (the leader's rule,
  2026-12-16): no other product's name, repository, issue numbers, paths or quotes in code, comments, test names,
  commits or the PR body. Describe the behaviour in our own words.
- The PR body names the platforms (macOS, Linux, Windows), the Windows gap (Claude Code's `PowerShell` tool keeps
  today's transcript-only clear) and Codex's Windows sandbox, not captured.

## Review Focus

1. **An engine update that changes its wrapper** (a word added after Claude Code's tail, Codex starting `-lc`, a Linux
   sandbox around the shell): no match, so the card stays with the transcript and never clears early. Task 1's
   negative forms.
2. **A command the table prints differently from the hook's text** (macOS `ps` shows a tab as `\011`; non-ASCII under
   the C locale as `M-` bytes): no match, transcript. Task 1's tab case.
3. **A new prompt with the same words asked while the table is read:** the child of the first approval, started before
   the second prompt, must not clear the second. Task 2, test 9.
4. **Two live sessions in one process:** a child cannot be told apart, so neither clears by process. Task 2, test 8.
5. **A wait cleared by its command whose transcript grows a moment later:** one count, `process`, never also
   `transcript`. Task 4, test 3.
6. **A Windows row without the host's argv** (an older PTY host, a line it could not read): no match, never a split of
   `args` of our own, so the card stays with the transcript. Task 1's argv-less rows, Task 2, test 12.

---

### Task 1: The approved command, read from a child's command line

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `cli/src/cable/hosts/approvedCommand.ts`
- Create: `cli/src/cable/hosts/approvedCommand.spec.ts`
- Create: `cli/src/cable/hosts/__fixtures__/approved-command/*.txt` and `*.argv.json` (the seven captured lines and
  the two Windows argvs, copied byte for byte)
- Create: `cli/src/cable/hosts/__fixtures__/approvedCommandLines.ts` (the test helper Tasks 2 and 4 import too)
- Modify: `.gitattributes` (one `-text` line for the captured lines)
- Modify: `cli/src/deviceClaude/asked.ts` (export `MAX_SUMMARY_BYTES`; the header's last sentence)

**Interfaces:**
- Consumes: `askedSummary(tool, input)` and `MAX_SUMMARY_BYTES` (now exported) of `deviceClaude/asked.ts`;
  `programName(token)` of `lib/processTable.ts`.
- Produces:
  - `hasCapturedForm(engine: string, platform: NodeJS.Platform): boolean`: `claude` or `codex` on `darwin`, `linux`
    or `win32`.
  - `type ChildLine = { args: string; nativeArgv?: readonly string[] }` (a process table row's two readings of its
    command line)
  - `approvedCommand(engine: string, platform: NodeJS.Platform, child: ChildLine): string | null`: `darwin` and
    `linux` read `child.args`; `win32` reads `child.nativeArgv` alone, and gives `null` without it.
  - `wholeSummary(summary: string): boolean`
  - `approves(engine: string, platform: NodeJS.Platform, child: ChildLine, summary: string): boolean`: `wholeSummary`,
    then a non-null `approvedCommand` whose `askedSummary('Bash', { command })` equals `summary`.
  - Test helper `__fixtures__/approvedCommandLines.ts`: `line(name)`, the file's text exactly as stored (read with
    ``readFileSync(new URL(`./approved-command/${name}.txt`, import.meta.url), 'utf8')``, never trimmed); `argv(name)`,
    the parsed `.argv.json` of a Windows line; `child(name)`, the row a table gives: `{ args: line(name) }`, with
    `nativeArgv: argv(name)` for the two Windows lines that have one; `RAN`, the commands the lines ran (Global
    Constraints): `posix`, `gitBash`, `codexWindows`, `powershellTool`; and the builders `MAC`, `LINUX`, `CODEX_MAC`,
    `CODEX_LINUX`, `GIT_BASH`, `CODEX_WIN`, each `(command) => ChildLine`.

- [ ] **Step 1: Copy the captured lines.** From the main checkout:

```sh
D='<the capture folder>'
F=cli/src/cable/hosts/__fixtures__/approved-command
mkdir -p "${F:?}" && cp "${D:?}"/*.txt "${D:?}"/*.argv.json "${F:?}"/ && (cd "${F:?}" && shasum -a 256 * && wc -c *)
```

Each sum and size must equal the Global Constraints' table; the folder gone or a sum that differs: stop and report,
never retype a line. Only the seven `.txt` and two `.argv.json` files are copied, not the folder's README. In
`.gitattributes`, after the signed fixtures' line: a comment (these are command lines as the process table gave them,
byte for byte; one holds a real LF, which `core.autocrlf` must never rewrite) and
`cli/src/cable/hosts/__fixtures__/approved-command/** -text`.

- [ ] **Step 2: Write the failing tests** in `approvedCommand.spec.ts`, with the helper first.

The helper's builders take a captured line and put another command in its command slot, quoted as its engine quotes
it; `swap(text, from, to)` throws unless `from` occurs exactly once, then returns `text.split(from).join(to)` (never
`String.replace`, whose `$` patterns a command may hold). With `posix = (c) => c.replaceAll("'", "'\\''")`,
``gitBash = (c) => c.replaceAll("'", `'"'"'`).replaceAll('"', '\\"')`` (Git Bash's `'` quoting, then the Windows line's
`\"`) and `win = (c) => c.replaceAll('"', '\\"')` (no command here has a backslash before a quote):
- `MAC(c)`: ``swap(line('macos-claude-bash'), `eval '${posix(RAN.posix)}'`, `eval '${posix(c)}'`)``; `LINUX(c)` the
  same on `linux-claude-bash`.
- `CODEX_MAC(c)`: `swap(line('macos-codex'), RAN.posix, c)`; `CODEX_LINUX(c)` the same on `linux-codex`.
- `GIT_BASH(c)`: `args` ``swap(line('windows-claude-gitbash'), `eval '${gitBash(RAN.gitBash)}'`, `eval '${gitBash(c)}'`)``,
  and `nativeArgv` the stored argv with its third item
  ``swap(argv[2], `eval '${sq(RAN.gitBash)}'`, `eval '${sq(c)}'`)``, `sq = (c) => c.replaceAll("'", `'"'"'`)` (in the
  argv the `\"` is already read as `"`).
- `CODEX_WIN(c)`: `args` ``swap(line('windows-codex'), `catch {}\n${win(RAN.codexWindows)}"`, `catch {}\n${win(c)}"`)``,
  and `nativeArgv` the stored argv with its third item ``swap(argv[2], `catch {}\n${RAN.codexWindows}`, `catch {}\n${c}`)``.

The POSIX builders give `{ args }` alone.

Keys are joined at run time as `deviceClaude/asked.spec.ts` joins `KEY`.

```ts
it('the captured lines are stored as taken, and each builder gives its row back from the command it ran', () => {
  for (const name of NAMES) expect(line(name).endsWith('\n') || line(name).includes('\r'), name).toBe(false)
  expect(line('windows-codex').split('\n')).toHaveLength(2)    // its one real LF
  expect(MAC(RAN.posix)).toEqual(child('macos-claude-bash'))
  expect(LINUX(RAN.posix)).toEqual(child('linux-claude-bash'))
  expect(CODEX_MAC(RAN.posix)).toEqual(child('macos-codex'))
  expect(CODEX_LINUX(RAN.posix)).toEqual(child('linux-codex'))
  expect(GIT_BASH(RAN.gitBash)).toEqual(child('windows-claude-gitbash'))
  expect(CODEX_WIN(RAN.codexWindows)).toEqual(child('windows-codex'))
})

it('each Windows argv is its line as CommandLineToArgvW reads it', () => {
  const heads = {
    'windows-claude-gitbash': ['C:\\x\\git\\bin\\bash.exe -c "', 'C:\\x\\git\\bin\\bash.exe', '-c'],
    'windows-codex': ['"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "',
      'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', '-Command'],
  } as const
  for (const [name, [head, program, flag]] of Object.entries(heads)) {
    const text = line(name as CapturedName)
    // Nothing on these lines that the documented rules read in more than one way.
    expect(text).not.toMatch(/\t|""|\\\\+"/)
    expect(text.startsWith(head) && text.endsWith('"'), name).toBe(true)
    expect(argv(name as CapturedName)).toEqual([program, flag, text.slice(head.length, -1).replaceAll('\\"', '"')])
  }
  // A backslash before anything but a quote stays as it is.
  expect(argv('windows-claude-gitbash')[2]).toContain(`export TEMP='C:\\Users\\person\\AppData\\Local\\Temp'`)
  expect(argv('windows-codex')).toEqual(['C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    '-Command', `try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n${RAN.codexWindows}`])
})

it.each([
  ['claude', 'darwin', 'macos-claude-bash', RAN.posix], ['claude', 'linux', 'linux-claude-bash', RAN.posix],
  ['claude', 'win32', 'windows-claude-gitbash', RAN.gitBash], ['codex', 'darwin', 'macos-codex', RAN.posix],
  ['codex', 'linux', 'linux-codex', RAN.posix], ['codex', 'win32', 'windows-codex', RAN.codexWindows],
] as const)('%s on %s: the captured row gives the command it ran, and approves its prompt', (engine, platform, name, ran) => {
  expect(approvedCommand(engine, platform, child(name))).toBe(ran)
  expect(approves(engine, platform, child(name), askedSummary('Bash', { command: ran }))).toBe(true)
})

it.each([
  ['claude', 'darwin', MAC], ['claude', 'linux', LINUX], ['claude', 'win32', GIT_BASH],
  ['codex', 'darwin', CODEX_MAC], ['codex', 'linux', CODEX_LINUX], ['codex', 'win32', CODEX_WIN],
] as const)('%s on %s: any command in its captured row, quotes and all, uncut', (engine, platform, form) => {
  for (const command of ['npm test', `echo "it's"`, `echo ${'a'.repeat(245)}`]) {
    expect(approvedCommand(engine, platform, form(command))).toBe(command)
    expect(approves(engine, platform, form(command), askedSummary('Bash', { command }))).toBe(command.length < 197)
  }
})

it('anchors on the tail: the Linux line\'s earlier \'eval\' is not the command', () => {
  expect(line('linux-claude-bash').split('eval')).toHaveLength(3)
  expect(approvedCommand('claude', 'linux', child('linux-claude-bash'))).toBe(RAN.posix)
})

it('a Windows row without its argv matches nothing, its line never read', () => {
  expect(approvedCommand('claude', 'win32', { args: line('windows-claude-gitbash') })).toBeNull()
  expect(approvedCommand('codex', 'win32', { args: line('windows-codex') })).toBeNull()
})

it('Claude Code\'s PowerShell tool holds its command on no part of its line', () => {
  expect(line('windows-claude-powershell-tool')).not.toContain('ping')
  expect(approvedCommand('claude', 'win32', { args: line('windows-claude-powershell-tool') })).toBeNull()
})

it.each([
  ['caffeinate', 'claude', 'darwin', { args: 'caffeinate -i -t 300' }],
  ['a login shell', 'codex', 'darwin', { args: `/bin/zsh -lc ${RAN.posix}` }],
  ['a shell not captured', 'codex', 'linux', { args: `/bin/sh -c ${RAN.posix}` }],
  ['a word after the tail', 'claude', 'darwin', { args: `${line('macos-claude-bash')}; echo` }],
  ['a Linux sandbox around the shell', 'claude', 'linux', { args: `bwrap --die-with-parent -- ${line('linux-claude-bash')}` }],
  ['Codex\'s Windows argv without its first line', 'codex', 'win32',
    { args: line('windows-codex'), nativeArgv: [argv('windows-codex')[0], '-Command', RAN.codexWindows] }],
  ['Codex\'s Windows row read as Claude Code\'s', 'claude', 'win32', child('windows-codex')],
  ['Claude Code\'s Git Bash row read as Codex\'s', 'codex', 'win32', child('windows-claude-gitbash')],
  ['another engine', 'cursor', 'darwin', child('macos-codex')],
] as const)('%s gives no command', (_, engine, platform, row) => {
  expect(approvedCommand(engine, platform, row)).toBeNull()
})

it('a wrapper holding another command does not approve the prompt', () => {
  expect(approves('claude', 'darwin', MAC(`${RAN.posix} && rm -rf build`), RAN.posix)).toBe(false)
})

it('a tab macOS ps prints as \\011 does not match the prompt\'s line', () => {
  expect(approves('claude', 'darwin', MAC('echo a\\011b'), askedSummary('Bash', { command: 'echo a\tb' }))).toBe(false)
})

it('a summary is whole only when one line, no key masked, and short of the cut', () => {
  expect(wholeSummary(RAN.posix)).toBe(true)
  expect(wholeSummary(askedSummary('Bash', { command: `${RAN.posix}\necho done` }))).toBe(false)
  expect(wholeSummary(askedSummary('Bash', { command: `export OPENAI_API_KEY=${KEY} && npm test` }))).toBe(false)
  expect(wholeSummary('a'.repeat(196))).toBe(true)
  expect(wholeSummary('a'.repeat(197))).toBe(false)
  const cut = askedSummary('Bash', { command: `ab${'🙂'.repeat(60)}` })
  expect(Buffer.byteLength(cut)).toBe(198)                     // a cut short of 200, which a check for 200 would miss
  expect(wholeSummary(cut)).toBe(false)
})

it('only the captured engines and platforms have a form', () => {
  expect(['claude', 'codex'].flatMap((e) => ['darwin', 'linux', 'win32'].map((p) => hasCapturedForm(e, p as NodeJS.Platform)))).toEqual(Array(6).fill(true))
  expect(hasCapturedForm('claude', 'freebsd')).toBe(false)
  expect(hasCapturedForm('cursor', 'darwin')).toBe(false)
})
```

`NAMES` is the helper's list of the seven line names, `CapturedName` their type.

- [ ] **Step 3: Run them to verify they fail**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/hosts/approvedCommand.spec.ts`
Expected: FAIL, `approvedCommand.js` cannot be resolved.

- [ ] **Step 4: Commit the red tests**, with the fixtures, the helper and `.gitattributes`
  (`test(devices): the approved command, read from a child's command line (red)`).

- [ ] **Step 5: Implement** `approvedCommand.ts` with the Interfaces' signatures and the Global Constraints' forms.
  The POSIX forms take the line as `ps` prints it, never decoded (macOS prints a backslash as itself and a tab or
  newline as `\011`, `\012`: checked on a Mac, 2026-12-16), so a command `ps` prints otherwise just does not match. The
  Claude bodies use the body grammar `(?:[^']|'\\'')*` (POSIX) and `(?:[^']|'"'"')*` (Git Bash), so the only lone `'`
  is the body's end; anchor the tail at the line's end. The `win32` forms read `child.nativeArgv` alone: no split of
  `args` here, and a row without it gives `null` (a comment says why: the host's `CommandLineToArgvW` split is the one
  way this code base reads a Windows argv). `wholeSummary`:
  `!s.endsWith(' …') && !s.includes('[secret]') && Buffer.byteLength(s) <= MAX_SUMMARY_BYTES - 4`, with a comment on
  why 4 (the widest character the cut stops before). A module comment says why exact: a child that is not the approved
  command must never clear a card that still waits (spec, Anti-goals).
  In `asked.ts`: `export const MAX_SUMMARY_BYTES = 200`; the header's last sentence becomes: its hook client runs only
  in the `harness` command's own process; the devices load `askedSummary` alone, to match an approved command's
  process to its prompt (`cable/hosts/approvedCommand.ts`).

- [ ] **Step 6: Run the spec and `src/deviceClaude/asked.spec.ts`; expect PASS. Commit** (`feat(devices): …`).

---

### Task 2: The observed source clears a hook-told shell wait by its approved command's process

**Effort:** xhigh (an async read the state can change under; the anti-goals). **Depends on:** Task 1, Task 6.

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts` (`ObservedDeps.processes`, `Entry`, `asked()`, `clearAsked()`,
  `checkOnce()`, a new private `clearByProcess()`)
- Test: `cli/src/cable/hosts/observed.spec.ts` (a new describe; `setup()`'s `procs` rows gain `ppid: 0, args: ''`)
- Modify, only if `npm run typecheck` asks: the `ObservedSource` fakes' `processes` rows in
  `cli/src/cable/cableSession.spec.ts` and `cli/src/cable/hosts/scannedApp.spec.ts` (add `ppid`, `args`)

**Interfaces:**
- Consumes: `approves`, `wholeSummary`, `hasCapturedForm`, `ChildLine` (Task 1); `listProcesses`' `nativeArgv`
  (Task 6); `line`, `child`, `RAN`, `MAC` of
  `__fixtures__/approvedCommandLines.ts` (Task 1).
- Produces: `ObservedDeps.processes(): Promise<readonly (Pick<RunningProcess, 'pid' | 'ppid' | 'args' | 'started' |
  'generation'> & { nativeArgv?: readonly string[] })[]>` (devices.ts passes `listProcesses` as today);
  `Entry.askedTool?: string`; `private clearAsked(entry: Entry, byProcess = false): void`.

- [ ] **Step 1: Write the failing tests** in a new describe `ObservedSource and the approved command's process`

Each test: `setup({ processes: vi.fn(async () => table) })`, `table` starting as `[{ pid: 100, ppid: 1, args: 'claude',
started: 0 }]`; `turn-start` with `transcriptPath: '/t/s.jsonl'`, `clock.t += 10_000`, `asked()` (tool `Bash`, summary
`RAN.posix`), a child `{ pid: 501, ppid: 100, ...child('macos-claude-bash'), started: sec(clock.t) + 1_000 }` (the
captured row itself; a builder's row is spread the same way; `sec(t) = Math.floor(t / 1000) * 1000`),
`clock.t += 3_000`, `await src.checkWorking()`. The transcript never grows unless a test says so. Every child line below is a
captured line, or one of Task 1's builders around it; none is written by hand but `caffeinate -i -t 300` and a plain
`node`.

1. `an approved Bash command's own process clears its wait within one check, the transcript not grown`: state
   `working`, `waitingOn` undefined, `changes` called, `logs` contains
   `[observed] waiting prompt · cleared · by process`, and no log line contains `capture-done`, `501`, `claude-248f`
   or `/Users/person`. **Red today.**
2. `it.each` kept waiting (state `needs-you`, `waitingOn` `RAN.posix`): a child that is not the command
   (`caffeinate -i -t 300`); a wrapper holding another command (``MAC(`${RAN.posix} && rm -rf build`)``); the captured
   line started before the prompt (`started: sec(since) - 1_000`); the captured line as another session's child
   (`ppid: 200`, `s2` listed with `callerPid: 200`, not waiting); the captured line as the agent's grandchild
   (`ppid: 502`, 502 a plain `node` child of 100); a denied prompt (no child at all).
3. `a prompt for another tool never clears by process`: `asked({ tool: 'Edit', summary: '/work/proj/a.ts' })` with a
   child `MAC('/work/proj/a.ts')`; and on `platform: 'win32'`, `asked({ tool: 'PowerShell', summary:
   RAN.powershellTool })` with the child `line('windows-claude-powershell-tool')` (the negative capture: its command is
   not on its line): both stay `needs-you`, `processes` not called.
4. `reads no table while no hook-told shell wait is open, and one a check however many wait`: after `turn-start` and
   after `needs-input` alone, `checkWorking()` calls `processes` 0 times; three sessions (`s1`, `s2`, `s3`, callers
   100, 200, 300) each asked, one check: 1 call; once all three are cleared, the next check: still 1.
5. `it.each` a summary that is not whole (`askedSummary` of `${RAN.posix}\necho done`, of
   `export OPENAI_API_KEY=${KEY} && npm test`, of a 300-byte command) with the child `MAC(command)` of the command that
   gives it: no table read, stays
   `needs-you`; then `stamps.set('/t/s.jsonl', clock.t + 1)` and the next check: `working`.
6. `a Codex session its own server runs is not cleared by a child of that server`: `setup({ served })` answering a
   `Served` for caller 100 (as `ObservedSource and a Codex session its own server runs` does); Codex events, the child
   `line('macos-codex')` of 100: `needs-you`, `processes` not called.
7. `a Codex session in a process of its own is cleared by its command's child`: `served` answering `undefined` (no
   daemon): the same child clears it.
8. `two live sessions in one process: neither clears by process`: `s1` and `s2` both with `callerPid: 100`, both asked
   `RAN.posix`, the child `line('macos-claude-bash')` of 100: both `needs-you`, `processes` not called.
9. `a new prompt asked while the table is read is not cleared by the first approval's process`: `processes` deferred;
   check starts; `clock.t += 2_000`; `asked()` again (same words: a new wait, `since` renewed); resolve with a child
   started at `sec(first since) + 1_000`, before the second prompt: `needs-you` after this check and after the next.
10. `a table read that fails clears nothing, logs nothing new, and the transcript pass still runs`: `processes`
    rejects; after one check `needs-you` and `logs` unchanged; with the stamp grown, the next check: `working`.
11. `on Windows, Claude Code's Git Bash child and Codex's PowerShell child clear their waits`: `platform: 'win32'`,
    `child('windows-claude-gitbash')` for a Claude session asked `RAN.gitBash`, `child('windows-codex')` for a Codex
    one asked `RAN.codexWindows` (`served` answering `undefined`): both `working`.
12. `on Windows, a child the table gives no argv for never clears its wait`: as 11, each child with `args` alone (an
    older PTY host, or a line it could not read): both `needs-you`; with the stamp grown, the next check: `working`.

- [ ] **Step 2: Run them to verify which fail**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/hosts/observed.spec.ts -t "approved command's process"`
Expected: 1, 7 and 11 FAIL (still `needs-you`), 4 FAILS (no read today, where it expects one); the rest (12 too) PASS
today and pin the anti-goals. Test 9 starts `const check = src.checkWorking()` before the second `asked()` and awaits it
after resolving the read.

- [ ] **Step 3: Commit the red tests.**

- [ ] **Step 4: Implement** in `observed.ts`:
  - `ObservedDeps.processes`' type as in Interfaces, its comment saying the 3 s check reads the parents, command lines
    (Windows: the host's argv) and starts too, only while a hook-told shell wait is open.
  - `Entry.askedTool`: the prompt's tool, from its hook; only a `Bash` prompt can be cleared by its command's process.
    `asked()` sets it from `e.tool`; `clearAsked()` drops it, and with `byProcess` logs the fixed
    `· by process` variant instead of the plain line.
  - `checkOnce()` awaits `this.clearByProcess(all)` first. It takes the candidates (Global Constraints), returns with
    none, keeps `{ e, pid: e.pid, asked: e.asked, since: e.since }` for each, reads `this.deps.processes()` once (a
    rejection returns quietly: the transcript pass runs), keeps only rows whose `ppid` is a candidate's `pid`, and for
    each candidate still the same (`this.entries.get(id) === e`, `needs-you`, the same `pid`, `asked` and `since`), with
    a child started at or after `sec(since)` that `approves(engine, platform, { args, nativeArgv }, asked)`:
    `clearAsked(e, true)`, `setState(e, 'working', now)`, `e.agent.lastActivityAt = now`, `emit()`. Comments say why:
    a direct child only (a pipeline's subshells and Git's launcher fork repeat the line below it); the same prompt
    re-checked after the read (a new one may have come); a shared process cannot tell whose child it is.

- [ ] **Step 5: Run `observed.spec.ts` whole, `npm run typecheck`, then commit.**

---

### Task 3: The two clear counts in the dial's vocabulary

**Effort:** high (mechanical, five files and the backend copy). **Depends on:** none.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`, and `backend/src/types/dialUsage.ts` as its byte-identical copy
- Modify: `cli/src/cable/dialUsage.ts` (`DialUsage.waitCleared`)
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsage.spec.ts`
- Modify: `docs/product-measurement.md` (one row in "The dial's counts", after `dial_needs_ignored_…`)

**Interfaces:**
- Produces: `export const DIAL_WAIT_CLEARED = ['process', 'transcript'] as const`,
  `export type DialWaitCleared = typeof DIAL_WAIT_CLEARED[number]` (beside `DIAL_NEEDS_ROW_KINDS`);
  `...DIAL_WAIT_CLEARED.map(k => \`dial_wait_cleared_${k}\` as const)` in `DIAL_DEVICE_METRICS` after the needs-ignored
  line; `DialUsage.waitCleared(by: DialWaitCleared): void`.

- [ ] **Step 1: Write the failing tests**

```ts
// dialUsageContract.spec.ts; written out from the spec's Measures, not from the contract's lists.
it('names an outside wait\'s clear by kind: two counts sent as they come, no flag', () => {
  const two = ['dial_wait_cleared_process', 'dial_wait_cleared_transcript']
  expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_wait_cleared_/.test(m)).sort()).toEqual(two)
  const usage = new Set<string>(DIAL_USAGE_METRICS), flags = new Set<string>(DIAL_FLAG_METRICS)
  const raw = new Set<string>(DIAL_WAIT_RAW_METRICS)
  for (const name of two) {
    expect(usage.has(name), name).toBe(true)
    expect(flags.has(name) || raw.has(name), name).toBe(false)
    expect(name.length, name).toBeLessThanOrEqual(64)
  }
})

// dialUsage.spec.ts
it('counts what ended each outside wait by its kind alone, with no dial attached', () => {
  const { usage, added } = rig()
  usage.waitCleared('process')
  usage.waitCleared('transcript')
  expect(added).toEqual(['dial_wait_cleared_process', 'dial_wait_cleared_transcript'])
  expect(vi.getTimerCount()).toBe(0)
})
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts -t "outside wait"`
Expected: FAIL (no such names; `waitCleared` is not a function).

- [ ] **Step 3: Commit the red tests.**

- [ ] **Step 4: Implement** the Interfaces; `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
  The docs row: question "What ends an outside agent's wait in the 3 s check?"; signal
  `dial_wait_cleared_<process|transcript>`; interpretation, in the table's style: each wait of an agent outside a
  Harness pane, on a prompt its own hook told of, that the devices' 3 s check ended: `process` once its approved shell
  command started (Claude Code and Codex; a one-line command shown whole, no key masked; an agent in a process of its
  own; never Claude Code's `PowerShell` tool on Windows), `transcript` once its transcript grew past the prompt. A wait
  a hook ended (turn start, turn error, Codex's interrupt, session end) or whose agent left is in neither, and the
  `dial_wait_*` rows above count every end as before; their share says how often the process ends a card the
  transcript would have held. From the CLI that brings this, those waits end at the command's start, so their
  `dial_wait_*` times read shorter than earlier ones. Never an id, command or session: the kind alone. Bounds: 100,000
  a day; a crash loses at most its last 5 s.

- [ ] **Step 5: Run both specs and `cd backend && npx vitest run src/types/dialUsage.test.ts`; expect PASS. Commit.**

---

### Task 4: Each outside wait the 3 s check ended is counted by kind

**Effort:** high. **Depends on:** Task 2, Task 3.

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts` (`Entry.cleared`, `asked()`, `clearByProcess()`, the transcript pass,
  `takeCleared`)
- Modify: `cli/src/services/devices.ts` (`countOutsideWaits`)
- Test: `cli/src/cable/hosts/observed.spec.ts`, `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: `DialWaitCleared`, `DialUsage.waitCleared` (Task 3); `clearByProcess` (Task 2); `line`, `RAN` of
  `__fixtures__/approvedCommandLines.ts` (Task 1).
- Produces: `Entry.cleared?: DialWaitCleared`; `takeCleared(agentId: string): DialWaitCleared | undefined` on
  `ObservedSource` (returns the mark and drops it).

- [ ] **Step 1: Write the failing tests**

In `observed.spec.ts` (the Task 2 describe and its helpers):
1. `takeCleared says once how the 3 s check ended a wait`: a process clear gives `'process'`, then `undefined`; a
   second wait cleared by its transcript gives `'transcript'`.
2. `a wait a hook ended, or a new prompt, leaves no mark`: `asked()` then `turn-stop` (past the grace) gives
   `undefined`; a wait cleared by its transcript and not taken, then a new `asked()`, gives `undefined`.
3. `a wait its command cleared stays marked by process when its transcript then grows`: process clear, stamp grown,
   one more check: `takeCleared` is `'process'`.

In `devices.spec.ts`, in the describe `in the dial's usage counts` (its `devices()` rig, `hook`, an `asked` event as
the other describes build it, its summary `RAN.posix`; Claude Code process 4242 on `linux`):
4. `an outside wait its approved command's process ended counts dial_wait_cleared_process once`:
   `readers.listProcesses` gives the child `{ pid: 5001, ppid: 4242, executable: 'bash',
   args: line('linux-claude-bash'), started: Date.now() + 1_000 }` (the captured Linux line itself) after the ask;
   `advanceTimersByTimeAsync(TURN_CHECK_MS)`: the counts hold
   `dial_wait_cleared_process: 1` and no `dial_wait_cleared_transcript`.
5. `one its transcript ended counts dial_wait_cleared_transcript once`: `readers.grew.set('/t/sess-1.jsonl', …)`.
6. `it.each` `turn-start`, `session-end`: a wait so ended counts no `dial_wait_cleared_*`.

- [ ] **Step 2: Run them to verify they fail**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/hosts/observed.spec.ts -t "takeCleared|marked|leaves no mark"`
and `npx vitest run src/services/devices.spec.ts -t "dial_wait_cleared"`.
Expected: 1-5 FAIL (`takeCleared` is not a function; no count); 6 PASSES today and pins "neither".

- [ ] **Step 3: Commit the red tests.**

- [ ] **Step 4: Implement**: `asked()` sets `entry.cleared = undefined` (a new wait); `clearByProcess` sets
  `'process'` and the transcript pass sets `'transcript'` when `e.asked !== undefined`, each before `setState`;
  `takeCleared` returns and drops it. In `countOutsideWaits`, for each ended wait, take the mark at once
  (`observed!.takeCleared(agentId)`), outside the `count` closure, since a count may be held until the devices' first
  view, and inside it add `usage.waitCleared(kind)` after `waitEnded` only when `listed` and a kind was taken.

- [ ] **Step 5: Run `observed.spec.ts` and `devices.spec.ts` whole.** An existing expectation that filters
  `dial_wait_` names and ends an outside wait by transcript growth now also sees `dial_wait_cleared_transcript`:
  update it (the intended count), nothing else. Commit.

---

### Task 5: The pane cases, recorded

**Effort:** medium. **Depends on:** none. **No behavior change:** no red test, one commit.

**Files:**
- Test: `cli/src/lib/askQuestion.more.spec.ts` (in `QuestionWatcher — polling`, beside its `session` helper)

- [ ] **Step 1: Write the test**

```ts
// A permission answered in a Harness pane closes its card as the dialog leaves (core/questions.ts onQuestionGone).
it.each(['claude', 'codex'] as const)('%s: its permission prompt is announced, then closed once the dialog leaves the pane', async (engine) => {
  const captures = [permission(engine), CLOSED, CLOSED]
  let i = 0
  const seen: string[] = [], gone: string[] = []
  const w = new QuestionWatcher({
    getSession: () => session({ engine }), capture: async () => captures[i++] ?? CLOSED, hasDevice: () => true,
    onQuestion: (_s, id) => { seen.push(id) }, onQuestionGone: (_s, id) => { gone.push(id) },
  })
  const tick = (): Promise<void> => (w as unknown as { tick: (s: string) => Promise<void> }).tick('s1')
  await tick()
  expect(seen).toEqual([idOf(permission(engine), engine)])
  await tick()
  expect(gone).toEqual([])          // one empty read may be a repaint
  await tick()
  expect(gone).toEqual(seen)
})
```

- [ ] **Step 2: Run it:** `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/askQuestion.more.spec.ts -t "leaves the pane"`.
  Expected: PASS for both. A failure is a finding for the leader, never a change to `cli/src/core/` or `lib/` here.

- [ ] **Step 3: Commit** (`test(questions): a permission answered in its pane closes its card, recorded`).

---

### Task 6: `listProcesses` keeps the Windows argv the PTY host gives

**Effort:** medium (one function, one file). **Depends on:** none.

**Files:**
- Modify: `cli/src/lib/sessionSearch/externals/support.ts` (`listProcesses`)
- Test: `cli/src/lib/sessionSearch/externals/support.spec.ts`

Not `externals/types.ts`: it is on the core's file list (`cli/src/architecture.coreFiles.txt`), so `RunningProcess`
gains no field; the field rides on `listProcesses`' own return type, as `startMarker` already does.

**Interfaces:**
- Produces: `listProcesses(): Promise<Array<RunningProcess & { startMarker?: string; nativeArgv?: readonly string[] }>>`:
  a row's `nativeArgv` (`ProcessRow.nativeArgv`, the host's `CommandLineToArgvW` split, `lib/windows/processTable.ts`)
  passed on as it came; a row without one gets none.

- [ ] **Step 1: Write the failing test**, beside `keeps a Windows start marker, and adds none to any other row`:

```ts
it('keeps the argv a Windows row comes with, and adds none to a row without', async () => {
  const nativeArgv = ['C:\\x\\bash.exe', '-c', 'echo "a b"']
  const row = { pid: 5, parentPid: 1, executable: 'bash.exe', args: 'C:\\x\\bash.exe -c "echo \\"a b\\""',
    startMarker: 'w:133456789012345678' }
  const [kept, bare] = await listProcesses(async () => [{ ...row, nativeArgv }, { ...row, pid: 6 }])
  expect(kept.nativeArgv).toEqual(nativeArgv)
  expect(bare).not.toHaveProperty('nativeArgv')
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/sessionSearch/externals/support.spec.ts -t "argv a Windows row"`
Expected: FAIL, `kept.nativeArgv` is undefined.

- [ ] **Step 3: Commit the red test.**

- [ ] **Step 4: Implement**: in `listProcesses`' map, `...(row.nativeArgv ? { nativeArgv: row.nativeArgv } : {})`, and
  the return type above; the doc comment says the argv is the host's split, which a reader of a Windows command line
  takes instead of splitting `args` again.

- [ ] **Step 5: Run `support.spec.ts` whole and `npm run typecheck`; expect PASS. Commit.**

---

## Verification

Platforms: macOS, Linux and Windows (the forms are per platform). PR CI's unit suite runs every parser and source test
on Linux with the platform as a parameter.

1. **End to end with the real engines** (the tester, locally; no workflow runs it on GitHub). Build the branch's CLI
   (`cd cli && npm run bundle`). Each run: an isolated daemon as `cli/e2e/harness/daemon.ts` makes it (its own data
   dir, auth dir, computer id and port, no backend), devices and outside agents on and a fake dial on the desk, as
   `cli/e2e/deviceCodexAsked.e2e.ts` starts them; a throwaway engine home (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) with
   Harness's plugin on as `harness device claude enable` and the dial setup's Codex plugin (hooks trusted) put it
   there, run with the isolated daemon's environment; the engine on a local mock of its model API (127.0.0.1, a fake
   key) that answers the first turn with one shell call, the command the captures ran on that platform and tool
   (Global Constraints: `RAN.posix` on macOS and Linux, `RAN.gitBash` in Git Bash, `RAN.codexWindows` for Codex on
   Windows, `RAN.powershellTool` for the `PowerShell` tool; Codex: `exec_command` with escalation, approval on
   request), then a short text. No account and no production. The engine runs in a terminal Harness does not own
   (a tmux on its own socket, or the system terminal). What a person sees, on the fake dial's frames: the card
   `<the command> · answer in …` appears; after **Yes** in the terminal it closes and the agent reads working within
   one 3 s check of the command's start, while the command still runs; on `main` it stayed the whole 40 s (Claude
   Code) or about 10 s (Codex). Also: the daemon log's `[observed] waiting prompt · cleared · by process`, the
   transcript's size unchanged at that moment, and `dial_wait_cleared_process: 1` in the data dir's `dial-usage.json`
   5 s later.
   - **macOS** (this Mac, zsh): Claude Code and Codex, Yes as above. Claude Code: **No** gives no process clear (the
     card goes with the transcript: `dial_wait_cleared_transcript`); a two-line command (`RAN.posix`, then
     `echo done` on a second line) keeps its card until the command ends. Codex: the time from Yes to the close,
     `main` against the branch.
   - **Linux** (an Ubuntu arm64 VM, bash): Claude Code and Codex, Yes; Claude Code, No.
   - **Windows** (a Windows 11 VM): Claude Code with Git Bash (`Bash` tool), Yes; Claude Code without Git Bash
     (`PowerShell` tool): the card stays until the transcript, the gap the PR names; Codex (its sandbox off), Yes.
   - One VM runs at a time.
2. **Numbers** (AGENTS.md rule 4; idle daemon work): on each platform, the median of 20 `listProcesses()` reads
   (`npx tsx -e` from `cli/`), and the devices process's CPU time over 60 s with no wait open (`main` and the branch:
   no added read) and with one wait open (the branch: one read each 3 s). At most two isolated daemons at once while
   measuring; a number taken on a busy machine says so.
3. **What PR CI does not run** (docs/validation-and-release.md): `cli-core` (`npm run test:core` in `cli/`, macOS,
   `HARNESS_TEST_WORKERS=4`), as `cli/src/services/devices.ts` changes; one **CLI end to end** run by hand on the
   branch's final head (Actions → CLI end to end → Run workflow, no inputs), as the dial's flow for outside agents
   changes. No serial, PTY, login-shell or process-image code changes.
4. **Local gates:** `python3 scripts/local-checks.py --list cli/src/cable/hosts/approvedCommand.ts
   cli/src/cable/hosts/observed.ts cli/src/deviceClaude/asked.ts cli/src/lib/dialUsageContract.ts
   cli/src/cable/dialUsage.ts cli/src/services/devices.ts cli/src/lib/askQuestion.more.spec.ts
   backend/src/types/dialUsage.ts docs/product-measurement.md cli/src/cable/hosts/__fixtures__/approvedCommandLines.ts
   cli/src/cable/hosts/__fixtures__/approved-command/macos-codex.txt .gitattributes
   cli/src/lib/sessionSearch/externals/support.ts` names `cli-core` alone (at
   `0f64634e0d`). Receipts
   from `python3 scripts/local-checks.py --run` in the PR body before ready.

**Found, not done:** an e2e file built on the e2e harness's outside agent with a process of its own, which starts each
captured wrapper as its child, would let PR CI's `linux-e2e` check the clear on every PR. Claude Code's Linux sandbox
wrapper, a login shell and Codex's Windows sandbox stay with the transcript until captured.
