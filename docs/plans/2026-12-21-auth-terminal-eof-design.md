# Design: the login terminal test keeps its keyboard open until the CLI is done (#5857)

## The failure

`cli/src/authCommand.spec.ts`, case "a pasted URL whose ?error= holds outside words says a fixed line, never those
words (#5366)", times out at 30 s on and off under a loaded full cli-core run, and passes alone.

## Cause

The case gives the CLI a terminal with `script(1)`, fed by `cat` reading a named pipe (the keyboard). The helper
`loginAtTerminal` types the URL and closes the keyboard in one step (`keys.end(paste)`).

Apple's `script` (shell_cmds `script/script.c`, main loop) handles the two differently:
- input read from stdin is queued and written to the terminal on a later turn of its loop;
- end-of-input writes `VEOF` (^D) to the terminal at once, when the terminal is in line mode.

When `script` reads the line and the end-of-input back to back, the ^D overtakes the queued line. An empty line ending in
^D is end-of-file to the CLI, so readline closes. The pasted line then waits unread, and the CLI waits out its 5-minute
callback. Load decides it: a slow `script` finds `cat` already gone, with the line and the end-of-input both waiting.

Seen in hung runs: stdin reached end-of-file about 25 ms after readline began reading, before the URL was typed. The
terminal then held the whole 473-byte line, unread, in line mode, and `cat` had exited. Outside the test,
`printf 'b\n' | script -q /dev/null sh -c 'sleep 0.3; od -c'` loses the line 10 of 10 times; with the input kept open
it is read 10 of 10 times.

## Change (test only)

- The helper types the URL at once, as a paste the terminal holds until the CLI reads it. That makes the race certain,
  so the case shows the cause on every run instead of under load only.
- The keyboard stays open until the CLI's output ends. Only then does it close, and `cat` and the shell end with it.
  The ^D can come only after the CLI is done. A CLI that ends early also ends the test with its output, not a 30 s hang.
- The prompt watch goes: nothing waits for the prompt any more.

No timeout changes. No product code changes.

## Approaches considered

- **Close the keyboard once the terminal has echoed the line.** Also correct, but it needs `script`'s own output read as
  well. Ending with the CLI's output is one signal the helper already reads.
- **A longer timeout.** It would only hide the hang.
- **Another terminal maker (node-pty, Python's pty).** That adds a dependency for a fault the helper can avoid.

## Same cause elsewhere

- `devicesCommand.spec.ts` `runAtTerminal` also types and closes in one step, but is not affected. Its `[y/N]` reads
  through readline at a terminal, in raw mode, and `script` sends ^D only in line mode.
- `cli/evals/dial-skill/testing/codexFake.ts` `inTerminal` keeps its keyboard open.

## Platforms

macOS is where the fault lives. Linux runs the same helper through util-linux `script`, which the change leaves
correct. Windows skips the case: it has no `script`.
