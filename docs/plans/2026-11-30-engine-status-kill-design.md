# The sign-in status read is never ended while a login renewal may be saving: design

One pull request, on #4689's `engineProcess.ts`. Requested by harness-pm. A short design: one product file. One change a person
can see, on Windows: where the daemon's environment spells the search path `Path`, the status was always unknown; now it is
answered (New's sign-in, the first-launch count, `session_migrate`). Approved by harness-pm.

## Intent

`lib/engineAccount.ts` asks `claude auth status --json` and `codex login status` whether the person is signed in, and ended
either with SIGKILL at 5 s. Claude Code renews a login that is due while it answers. Harness must not be what cuts it.

## What is known

Claude Code 2.1.332 and codex 0.172.0, Linux arm64, Podman, no network, a dummy login, a local stub. **No real login has been
seen lost by this.** `claude auth status --json` prints its answer at 0.1 s and goes on renewing: a 2 s renewal is saved, exit at
2.1 s (1); a 25 s one is cut by Claude Code itself at 8.5 s whatever its input is (3); our SIGKILL at 5 s cut an 8 s one (5).
`codex login status` with a login due answers at 27 ms and renews nothing (1).
Asked by the New dialog's probe (edge process, at most one claude and one codex a probe), once an installation by the gateway,
and by `services/sessionMigrate.ts` (edge process, the probe of the one target engine: signed out refuses, unknown does not).
Today the answer waits for the process to exit, so a slow renewal delays it, up to 5 s, and then reads as unknown.

## Approaches

- **A, chosen:** start with `startEngine`, take the answer when it is complete, never signal, hold nothing open: Claude Code ends by
  itself.
- **B:** a longer kill time (30 s). Still a kill, and only moves it.
- **C:** keep the kill and ask less often. The same.

## Decided

- **Start:** `startEngine({ file: engineBin(engine), args, env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })`. ENOENT,
  `WindowsProgramRefused` and any other throw answer null (unknown), as today. It looks the file up in the same environment, on Windows in any spelling of
  `Path` (today `PATH` alone).
- **Answer, Claude:** the output is read to 64 KiB (then read and dropped) and parsed as soon as it is complete JSON with a boolean
  `loggedIn`, or at the process's `close`. At 5 s: what is complete by then, else null. Never earlier than complete, never signalled.
- **Answer, Codex:** its exit code (0 signed in, any other false), at `close`. At 5 s still running: null. A signal: null.
- **After the answer:** its output is read and dropped, its end watched. One that still runs 60 s after the caller was told (so
  65 s after the start when there was no answer) is said once (`[account] claude status left running · pid N`, then `… ended · pid N`). No output, path or account.
- **No sharing:** each ask is its own process and its own answer, as today (a person who signs in is asked again). At most 4
  unfinished status processes an engine; the fifth ask answers null and starts nothing. It bounds a hung one, and Claude Code's
  own 8.5 s means it is reached only by five probes within that time. A probe asks once and shows "unknown" as it does now.

## Limits, not fixed here

An answer taken as soon as it is complete can say "signed in" while a renewal is still on its way. If that renewal fails, the
next ask says so, as each ask is its own.

Claude Code's own 8.5 s cut. A daemon that goes while a process runs: the output pipe closes (it has printed its answer), its own
exit follows as before. Locks a killed process leaves are not ours.

## Later: Codex's status is ended past its bound (#5995)

Four `codex login status` runs on one Mac never ended, so all four places stayed taken and every later ask answered
"unknown" until the daemon restarted. Codex can wait with no deadline on a keyring or keychain prompt no one answers, when
its login is kept there (#5995's cause check: seen on Linux, read in Codex's source for macOS). "Never signalled" protects a
login being saved: Claude Code renews while it answers. Codex's status does not. By Codex's own source (`rust-v0.177.4`,
`cli/src/login.rs`) it loads the config and the login and prints a line: it saves no renewal, takes no lock and reads no
input. So ending it cuts no write.

So a Codex status run still running 60 s after its answer is ended: `SIGTERM` to its own process group (`startEngine` starts
it in a session of its own), then `SIGKILL` 5 s later. On Windows the runner is ended, and its job ends codex with it. Each
signal is sent only while its end is not yet seen, so a reused pid is never signalled. Its group holds only that run and what
it started: a sign-in (`codex login`) is started apart (`lib/engineSignIn.ts`) and is never reached. Its end is logged once,
`[account] codex status ended by Harness · pid N`, and frees its place. The cap of 4 stays. If it cannot be signalled, it is
left and logged as before. Claude Code's run is still never signalled.

## Constraints

Core untouched. No login file named. Fake engines only. macOS, Linux, Windows (one small Node per ask on Windows, #4689). No
setting. Numbers before and after with a fake that prints its JSON and then takes 2 s to exit: time to the answer.

## Tests that must fail first

Fakes that record each signal: an answer at once when the JSON is complete although the process runs 2 s more (red: today waits
for exit); no signal at 5 s (red: today SIGKILL), and a process that outlives its starter; incomplete JSON at 5 s is unknown;
oversized output is dropped; a split chunk across a character; Codex's exit codes and a null exit; a left one is said and says its
end; the 4; ENOENT, a refused batch file, an engine that exits at once. The existing cases unchanged.

## Design (docs/feature-design-rules.md)

Stores and syncs nothing. 1: at most 4 an engine in a process, in memory. 2: one set. 3: unchanged. 4: above. 5: the result's shape is
unchanged. 6: none. 7: none. 8: the person's own account. 9: above. 10: above.
