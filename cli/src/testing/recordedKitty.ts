/**
 * kitty 0.32.2 as it ran on Ubuntu 24.04, for the kitty adapter's specs (docs/plans/2026-11-19-dial-linux-plan.md,
 * Task 8; spec § 3.3). Recorded 2026-11-19 in a disposable `arm64v8/ubuntu:24.04` container (Podman on macOS), from
 * the archive's packages: kitty 0.32.2-1ubuntu0.4 (it ships `/usr/bin/kitten` beside `/usr/bin/kitty`), xvfb
 * 2:21.1.12-1ubuntu1.9, libgl1-mesa-dri 25.2.8-0ubuntu0.24.04.5, fontconfig 2.15.0-1.1ubuntu2 and fonts-dejavu-core
 * 2.37-8. Nothing else installed; no account.
 *
 * How it was made: user `u` (uid 1000) on host `box`, `Xvfb :99 -screen 0 1280x800x24`, `DISPLAY=:99`,
 * `LIBGL_ALWAYS_SOFTWARE=1`. The agent's kitty was `kitty -o allow_remote_control=socket-only --listen-on
 * unix:/tmp/kitty --directory /work sh -c '…; exec cat >> landed'`, so each line typed into its window landed in a
 * file through the window's tty (Enter arrives as `\n` there). `kitten @ --to unix:/tmp/kitty launch --title other`
 * opened the second window and `set-window-title --match id:1 agent` named the first. Every command ran from outside
 * kitty, as the daemon runs; each value is its exact argv, exit code and output. The socket kitty made was
 * `srwxr-xr-x u u /tmp/kitty`, and kitty removed it when it quit. The Enter after each line was `send-key --match id:1
 * enter` then, with window 1 focused; `sendKeyOtherActive` shows why the adapter sends `enter` instead.
 *
 * The values with window 2 active (`sendKeyOtherActive`, `sendTextOtherActive`, `enter`) were recorded the same day in
 * the same way, with python3 3.12.3-0ubuntu2.1 also installed: `kitty -o allow_remote_control=socket-only --listen-on
 * unix:/tmp/kitty python3 raw.py w1`, then `kitten @ --to unix:/tmp/kitty launch --type=window python3 raw.py w2`,
 * which made window 2 active (`ls` said so before and after). `raw.py` puts its tty in raw mode and appends each read
 * to its file as Python's repr, so `landed` is the bytes each window's program read, untranslated, keyed by window id.
 *
 * The focus by process (`focusWindowPid`, `focusWindowPidDescendant`, `focusWindowPidMissing`) was recorded
 * 2026-11-21 the same way, with python3 3.12.3-0ubuntu2.1 and procps 2:4.0.4-4ubuntu3.3 (for `ps`) also installed:
 * `kitty -o allow_remote_control=socket-only --listen-on unix:/tmp/kitty --directory /work sh -c 'sh -c "sleep
 * 100000; true"; true'`, then `kitten @ --to unix:/tmp/kitty launch --type=tab --title other cat`, which made tab 2
 * (window 2) active and left window 1 in the inactive tab 1. Window 1's processes, by `ps`: `sh` 1430 (kitty's child),
 * its `sh` 1431 and that one's `sleep` 1432, all one process group, the tty's foreground one. Before each focus
 * `focus-window --match id:2` made tab 2 active again. Whether window 1 and its tab became active was read from `ls`:
 * its `is_active` fields alone.
 *
 * The focused window by `get-colors --match` (`focusedMatch`, for the dial's focus follow:
 * docs/plans/2026-11-23-dial-wezterm-kitty-focus-follow-plan.md, Task 1) was recorded 2026-11-23 in a disposable
 * `ubuntu:24.04` container (`--platform linux/arm64`, Docker on macOS), with the same kitty, xvfb, libgl1-mesa-dri,
 * fontconfig, fonts-dejavu-core and procps, and openbox 3.6.1-12build5 and xdotool 1:3.20160805.1-5build1 also
 * installed. User `u` (uid 1001), `Xvfb :99 -screen 0 1280x800x24` with `openbox` on it, `DISPLAY=:99`,
 * `LIBGL_ALWAYS_SOFTWARE=1`. `kitty -o allow_remote_control=socket-only --listen-on unix:/tmp/kitty sh -c 'sleep
 * 100000'` made window 1; `kitten @ --to unix:/tmp/kitty launch --type=tab --title other sleep 100000` made window 2
 * in tab 2, `launch --type=os-window --title osw sleep 100000` made window 3 in a second OS window, and `focus-window
 * --match id:1` came last; `get-colors` was asked after each, from outside kitty. The two kittys were two such
 * processes, on `unix:/tmp/kA` and `unix:/tmp/kB`, the second started 4 s after the first; then `xdotool
 * windowactivate` gave the first one's OS window the X focus. Each password mode was a kitty of its own, asked under
 * `timeout 10`: an exit within a second is a refusal, a wait to the timeout a prompt in kitty's window.
 *
 * The window by its process (`byProcess`, for a startup dialog outside a pane:
 * docs/plans/2026-12-17-startup-dialogs-outside-pane-plan.md, Task 4) was recorded 2026-12-17 in a disposable
 * `ubuntu:24.04` container (arm64, Podman on macOS) with kitty 0.32.2-1ubuntu0.4, xvfb 2:21.1.12-1ubuntu1.9,
 * libgl1-mesa-dri 25.2.8-0ubuntu0.24.04.5, fontconfig 2.15.0-1.1ubuntu2, fonts-dejavu-core 2.37-8, procps
 * 2:4.0.4-4ubuntu3.3 and iproute2 6.1.0-1ubuntu6.4 (for `ss`). User `u` (uid 1000), `Xvfb :99 -screen 0 1920x1080x24`,
 * `DISPLAY=:99`, `LIBGL_ALWAYS_SOFTWARE=1`, and `claude-like` a copy of `/bin/sleep`, standing in for an agent. The
 * agent's kitty was `kitty -o allow_remote_control=socket-only --listen-on unix:/tmp/kitty -o remember_window_size=no
 * -o initial_window_width=130c -o initial_window_height=40c --directory /work sh -c 'cat /work/trust.txt; claude-like
 * 100000; true'`, `trust.txt` holding CLAUDE_TRUST_PROMPT's bytes (lib/__fixtures__/takeoverScreens.ts); a second kitty
 * the same with remote control off (no `allow_remote_control`) and `--listen-on unix:/tmp/kitty-off`, its window `sh -c
 * 'claude-like 100001; true'`; a third, user `v`'s (uid 1001), with remote control on at `unix:/tmp/kitty-v`. Every
 * command ran as `u`, from outside kitty. The macOS rows (`lsof`) were recorded the same day on macOS 27.2.1 (lsof
 * 4.91), with no kitty: node listener A at a path in a scratch folder, and its child B listening at its own path and
 * connected to A.
 */
export const RECORDED_KITTY = {
  source: 'recorded',
  version: '0.32.2',
  /** Under Xvfb with Mesa's llvmpipe it came up. With only kitty, xvfb and libgl1-mesa-dri installed it exited 1 at
   *  once, printing `Failed to find and load fontconfig`. */
  startsUnderXvfb: true,
  how:
    'Xvfb :99 and LIBGL_ALWAYS_SOFTWARE=1 (Mesa llvmpipe, OpenGL 4.5), with fontconfig and fonts-dejavu-core ' +
    'installed beside kitty, xvfb and libgl1-mesa-dri; kitty fails to start without fontconfig.',
  /** As the agent window's shell had them (beside `KITTY_PID`, `KITTY_PUBLIC_KEY` and `KITTY_INSTALLATION_DIR`).
   *  `--listen-on` is taken as it is. */
  env: { KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/tmp/kitty' },
  /** The two `kitty.conf` lines `docs/cli.md` gives (`allow_remote_control socket-only`, `listen_on unix:/tmp/kitty`)
   *  and no flags: kitty adds `-<its pid>` to a path from `kitty.conf`, and listens there. */
  envFromConf: { KITTY_WINDOW_ID: '1', KITTY_LISTEN_ON: 'unix:/tmp/kitty-4555' },
  /** `kitty --listen-on unix:/tmp/kitty-off` with remote control off (kitty's default): no socket is made and no
   *  `KITTY_LISTEN_ON` is set, the same as with no `--listen-on` at all. */
  envRemoteControlOff: { KITTY_WINDOW_ID: '1' },
  /** `kitten @ --to unix:/tmp/kitty ls`, after `focusWindow`: one OS window, one tab, windows 1 (`agent`) and 2
   *  (`other`). */
  ls:
    '[\n' +
    '  {\n' +
    '    "background_opacity": 1.0,\n' +
    '    "id": 1,\n' +
    '    "is_active": true,\n' +
    '    "is_focused": true,\n' +
    '    "last_focused": true,\n' +
    '    "platform_window_id": 2097164,\n' +
    '    "tabs": [\n' +
    '      {\n' +
    '        "active_window_history": [\n' +
    '          1,\n' +
    '          2\n' +
    '        ],\n' +
    '        "enabled_layouts": [\n' +
    '          "fat",\n' +
    '          "grid",\n' +
    '          "horizontal",\n' +
    '          "splits",\n' +
    '          "stack",\n' +
    '          "tall",\n' +
    '          "vertical"\n' +
    '        ],\n' +
    '        "groups": [\n' +
    '          {\n' +
    '            "id": 1,\n' +
    '            "windows": [\n' +
    '              1\n' +
    '            ]\n' +
    '          },\n' +
    '          {\n' +
    '            "id": 2,\n' +
    '            "windows": [\n' +
    '              2\n' +
    '            ]\n' +
    '          }\n' +
    '        ],\n' +
    '        "id": 1,\n' +
    '        "is_active": true,\n' +
    '        "is_focused": true,\n' +
    '        "layout": "fat",\n' +
    '        "layout_opts": {\n' +
    '          "bias": 50,\n' +
    '          "full_size": 1,\n' +
    '          "mirrored": false\n' +
    '        },\n' +
    '        "layout_state": {\n' +
    '          "biased_map": {},\n' +
    '          "main_bias": [\n' +
    '            0.5,\n' +
    '            0.5\n' +
    '          ],\n' +
    '          "num_full_size_windows": 1\n' +
    '        },\n' +
    '        "title": "agent",\n' +
    '        "windows": [\n' +
    '          {\n' +
    '            "at_prompt": false,\n' +
    '            "cmdline": [\n' +
    '              "cat"\n' +
    '            ],\n' +
    '            "columns": 70,\n' +
    '            "cwd": "/work",\n' +
    '            "env": {\n' +
    '              "KITTY_WINDOW_ID": "1"\n' +
    '            },\n' +
    '            "foreground_processes": [\n' +
    '              {\n' +
    '                "cmdline": [\n' +
    '                  "cat"\n' +
    '                ],\n' +
    '                "cwd": "/work",\n' +
    '                "pid": 4265\n' +
    '              }\n' +
    '            ],\n' +
    '            "id": 1,\n' +
    '            "is_active": true,\n' +
    '            "is_focused": true,\n' +
    '            "is_self": false,\n' +
    '            "lines": 11,\n' +
    '            "pid": 4265,\n' +
    '            "title": "agent",\n' +
    '            "user_vars": {}\n' +
    '          },\n' +
    '          {\n' +
    '            "at_prompt": false,\n' +
    '            "cmdline": [\n' +
    '              "cat"\n' +
    '            ],\n' +
    '            "columns": 70,\n' +
    '            "cwd": "/work",\n' +
    '            "env": {\n' +
    '              "KITTY_WINDOW_ID": "2"\n' +
    '            },\n' +
    '            "foreground_processes": [\n' +
    '              {\n' +
    '                "cmdline": [\n' +
    '                  "cat"\n' +
    '                ],\n' +
    '                "cwd": "/work",\n' +
    '                "pid": 4288\n' +
    '              }\n' +
    '            ],\n' +
    '            "id": 2,\n' +
    '            "is_active": false,\n' +
    '            "is_focused": false,\n' +
    '            "is_self": false,\n' +
    '            "lines": 11,\n' +
    '            "pid": 4288,\n' +
    '            "title": "other",\n' +
    '            "user_vars": {}\n' +
    '          }\n' +
    '        ]\n' +
    '      }\n' +
    '    ],\n' +
    '    "wm_class": "kitty",\n' +
    '    "wm_name": "kitty"\n' +
    '  }\n' +
    ']\n',
  /** Run after `launch` opened window 2; `ls` after it says window 1 is focused. It printed nothing. */
  focusWindow: { args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'id:1'], code: 0 },
  /** `landed` is what reached the window's program after this and Enter. Printed nothing. */
  sendText: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'send-text', '--match', 'id:1', '--', 'hello agent'],
    code: 0,
    landed: 'hello agent\n',
  },
  /** `sent` is the argument after `--` of the same `send-text`, then Enter. kitty reads Python escapes in it:
   *  a lone backslash is read as an escape (`\n` lands a newline, `\x1b` an escape byte), and doubling every
   *  backslash lands the words as typed. Each exited 0 and printed nothing. */
  sendTextBackslash: [
    { sent: 'a\\nb', landed: 'a\nb\n' },
    { sent: '\\x1b[31m', landed: '\u001b[31m\n' },
    { sent: 'c:\\new', landed: 'c:\new\n' },
    { sent: 'a\\\\nb', landed: 'a\\nb\n' },
    { sent: '\\\\x1b[31m', landed: '\\x1b[31m\n' },
    { sent: 'c:\\\\new', landed: 'c:\\new\n' },
  ],
  /** kitty 0.32.2 sends the key to the active window, whatever `--match` names: a shell there would run its line. It
   *  printed nothing. */
  sendKeyOtherActive: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'send-key', '--match', 'id:1', 'enter'],
    code: 0,
    landed: { 1: '', 2: '\r' },
  },
  /** `send-text` reaches the window `--match` names, the active one or not. Printed nothing. */
  sendTextOtherActive: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'send-text', '--match', 'id:1', '--', 'words'],
    code: 0,
    landed: { 1: 'words', 2: '' },
  },
  /** Enter as the adapter sends it, after `sendTextOtherActive`: `\r` as two characters, which kitty reads as the
   *  carriage return the Enter key sends, to the matched window alone. Printed nothing. */
  enter: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'send-text', '--match', 'id:1', '--', '\\r'],
    code: 0,
    landed: { 1: '\r', 2: '' },
  },
  /** `kitty @` reaches the same `kitten @` (here `ls`, printing the same JSON). */
  kittyAt: { args: ['kitty', '@', '--to', 'unix:/tmp/kitty', 'ls'], code: 0 },
  /** `kitty +kitten @` is not a form 0.32.2 takes: stdout empty, stderr the list of kittens and this last line. */
  kittyPlusKitten: {
    args: ['kitty', '+kitten', '@', '--to', 'unix:/tmp/kitty', 'ls'],
    code: 1,
    stderrLastLine: 'No kitten named @\n',
  },
  /** A kitty that listens but refuses the request: `allow_remote_control=password` with
   *  `remote_control_password=pw focus-window`, the request sent with no password. Remote control fully off makes no
   *  socket (`envRemoteControlOff`), so this is the refusal a socket in `KITTY_LISTEN_ON` can answer. */
  remoteControlOff: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty-pw', 'focus-window', '--match', 'id:1'],
    code: 1,
    stderr: 'Error: Remote control is disabled. Add allow_remote_control to your kitty.conf\n',
  },
  /** No socket at that path. A socket whose kitty had quit answered the same: kitty removes its socket on exit. */
  noSocket: {
    args: ['kitten', '@', '--to', 'unix:/tmp/nothing', 'ls'],
    code: 1,
    stderr: 'Error: dial unix /tmp/nothing: connect: no such file or directory\n',
  },
  /** `pid:` names window 1's own process, kitty's child: tab 1 became active, with window 1 its active window. It
   *  printed nothing. */
  focusWindowPid: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'pid:1430'],
    code: 0,
    windowActive: true,
    tabActive: true,
  },
  /** A process two levels below window 1's own (`sleep` 1432) matches no window, although `ls` lists it among the
   *  window's `foreground_processes`: `pid:` matches the window's own process alone. The one level below (`sh` 1431)
   *  answered the same. Tab 2 stayed active; window 1 stayed what it was before, its own tab's active window. */
  focusWindowPidDescendant: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'pid:1432'],
    code: 1,
    stderr: 'Error: No matching windows for expression: pid:1432\n',
    tabActive: false,
  },
  /** A pid no window holds. Tab 2 stayed active. */
  focusWindowPidMissing: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'pid:99999'],
    code: 1,
    stderr: 'Error: No matching windows for expression: pid:99999\n',
  },
  missingWindow: {
    args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'id:99'],
    code: 1,
    stderr: 'Error: No matching windows for expression: id:99\n',
  },
  /** Which window is kitty's focused one (header, "The focused window by `get-colors --match`"). `focused`,
   *  `notFocused`, `orFocused` and `orNone` were asked after `focus-window --match id:1`, window 2 in tab 2 and window 3
   *  in the second OS window. A match prints kitty's colour table (277 lines, the same for each) and nothing on
   *  stderr. */
  focusedMatch: {
    focused: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-colors', '--match', 'id:1 and state:focused'],
      code: 0,
      stderr: '',
      stdoutFirstLine: 'active_border_color     #00ff00',
    },
    notFocused: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-colors', '--match', 'id:2 and state:focused'],
      code: 1,
      stderr: 'Error: No matching windows for expression: id:2 and state:focused\n',
    },
    /** kitty 0.32.2 takes parentheses in `--match`. */
    orFocused: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-colors', '--match', 'state:focused and (id:2 or id:1)'],
      code: 0,
      stderr: '',
    },
    orNone: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-colors', '--match', 'state:focused and (id:2 or id:3)'],
      code: 1,
      stderr: 'Error: No matching windows for expression: state:focused and (id:2 or id:3)\n',
    },
    /** `state:focused` matched the new window and no longer the one before after `launch --type=tab` (2, not 1),
     *  `launch --type=os-window` (3, not 2) and `focus-window --match id:1` (1, not 2 or 3). */
    followed: { focusWindow: true, newTab: true, newOsWindow: true },
    /** With window 2 focused in tab 2, `id:1 and state:active` matched (exit 0) as `id:2 and state:active` did:
     *  `state:active` is each tab's active window, so it cannot say which one has the focus. */
    activeOfEveryTab: true,
    /** Two kitty processes: `id:1 and state:focused` matched in both (exit 0), whichever had the X focus, before and
     *  after `xdotool windowactivate` moved it; `id:1 and state:focused_os_window`, alone or with `state:focused`,
     *  matched in neither (exit 1, `No matching windows`). */
    twoKittys: { bothFocused: true, focusedOsWindow: false },
    /** `allow_remote_control=password` with no `remote_control_password`, the request sent with no password: refused
     *  at once, with the stderr of `remoteControlOff`: no prompt waited for the person. */
    password: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty-pw', 'get-colors', '--match', 'id:1 and state:focused'],
      code: 1,
      stderr: 'Error: Remote control is disabled. Add allow_remote_control to your kitty.conf\n',
      ms: 29,
      askedThePerson: false,
    },
    /** The same with `-o 'remote_control_password=pw get-colors'`: refused at once, the same way. */
    passwordSet: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty-pw', 'get-colors', '--match', 'id:1 and state:focused'],
      code: 1,
      stderr: 'Error: Remote control is disabled. Add allow_remote_control to your kitty.conf\n',
      ms: 24,
      askedThePerson: false,
    },
    /** The mean of 20 `focused` calls one after another, in ms. */
    callMs: 11.5,
  },
  /** A window found by its own process, on the socket its kitty listens on (header, "The window by its process"). */
  byProcess: {
    /** `ps -axo pid=,ppid=,comm=`: kitty 1467 made the agent's window, whose own process is kitty's child `sh` 1526, with
     *  no helper between them; the agent `claude-like` 1530 runs under it. kitty 1468 is the one with remote control off
     *  (its window `sh` 1527, its agent 1528), kitty 1629 user `v`'s (1664, 1665). 1674 and 1675 are the reading shell
     *  and `ps` itself. */
    ps:
      '      1       0 sleep\n   1463       1 Xvfb\n   1467       1 kitty\n   1468       1 kitty\n   1526    1467 sh\n' +
      '   1527    1468 sh\n   1528    1527 claude-like\n   1530    1526 claude-like\n   1629       1 kitty\n' +
      '   1664    1629 sh\n   1665    1664 claude-like\n   1674       0 sh\n   1675    1674 ps\n',
    /** `ps -o pid=,tty= -p 1467,1468,1526,1527,1528,1530,1629,1664,1665`: each kitty on no terminal, each window's
     *  processes on its own. */
    ttys: '   1467 ?\n   1468 ?\n   1526 pts/1\n   1527 pts/0\n   1528 pts/0\n   1530 pts/1\n   1629 ?\n   1664 pts/2\n' +
      '   1665 pts/2\n',
    /** The window's screen by its own process, with its colours: kitty writes colours as `38:5:<n>` and starts each row
     *  that holds text with `\e[m`; the rows below the last with text are not printed. Nothing on stderr. */
    getText: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-text', '--match', 'pid:1526', '--ansi'],
      code: 0,
      stdout: [
        `\u001b[m\u001b[38:5:220m${'─'.repeat(100)}`,
        '\u001b[m \u001b[22;1;38:5:220mAccessing workspace:',
        '',
        '\u001b[m \u001b[22;1m/tmp/project',
        '',
        '\u001b[m Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open',
        '\u001b[m source project, or work from your team). If not, take a moment to review what’s in this folder first.',
        '',
        '\u001b[m Claude Code’ll be able to read, edit, and execute files here.',
        '',
        '\u001b[m \u001b[22;2mSecurity guide',
        '',
        '\u001b[m \u001b[38:5:153m❯\u001b[39m \u001b[38:5:153mNo, exit',
        '\u001b[m   Yes, I trust this folder',
        '',
        '\u001b[m \u001b[22;2;3mEnter to confirm · Esc to cancel',
        '',
      ].join('\n'),
      stderr: '',
    },
    /** The agent, one level below the window's own process: no window, as `focus-window` found none
     *  (focusWindowPidDescendant). Nothing on stdout. */
    getTextBelow: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-text', '--match', 'pid:1530', '--ansi'],
      code: 1,
      stderr: 'Error: No matching windows for expression: pid:1530\n',
    },
    /** A pid no window holds. */
    getTextMissing: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'get-text', '--match', 'pid:99999', '--ansi'],
      code: 1,
      stderr: 'Error: No matching windows for expression: pid:99999\n',
    },
    /** kitty with remote control off made no socket at its `--listen-on` path. */
    getTextOff: {
      args: ['kitten', '@', '--to', 'unix:/tmp/kitty-off', 'get-text', '--match', 'pid:1527', '--ansi'],
      code: 1,
      stderr: 'Error: dial unix /tmp/kitty-off: connect: no such file or directory\n',
    },
    /** `focus-window` by the same process, after the reads. Printed nothing. */
    focusWindow: { args: ['kitten', '@', '--to', 'unix:/tmp/kitty', 'focus-window', '--match', 'pid:1526'], code: 0 },
    /** `ss -xlnH`: the machine's listening unix sockets, every account's, with no process named. kitty 1467's
     *  `/tmp/kitty`, user `v`'s `/tmp/kitty-v`, and Xvfb's two, the second abstract (`@`). None is kitty 1468's. */
    ss: {
      args: ['ss', '-xlnH'],
      code: 0,
      stdout:
        'u_str LISTEN 0      128             /tmp/kitty 1565166 * 0\n' +
        'u_str LISTEN 0      4096    /tmp/.X11-unix/X99 1557413 * 0\n' +
        'u_str LISTEN 0      128           /tmp/kitty-v 1575584 * 0\n' +
        'u_str LISTEN 0      4096   @/tmp/.X11-unix/X99 1557412 * 0\n',
    },
    /** The socket links among each kitty's `/proc/<pid>/fd`, by inode (herdrOuter.ts procSockets): 1467's X11
     *  connection and its listening socket, 1468's X11 connection alone. User `v`'s kitty's folder was not readable
     *  (`ls: cannot open directory '/proc/1629/fd': Permission denied`), its socket `/tmp/kitty-v` owned by uid 1001. */
    sockets: { 1467: ['1566769', '1565166'], 1468: ['1565158'], 1629: null },
    /** macOS: `lsof -a -p <pid> -U -F n` (stderr not read). A process's `n` rows name the path it listens at, once for
     *  the listening socket and once for each connection accepted on it, and `->` and the peer's address for every
     *  other unix socket: B's connection to A names no path. A pid with no such process printed nothing and exited 1. */
    lsof: {
      listener: {
        args: ['/usr/sbin/lsof', '-a', '-p', '84370', '-U', '-F', 'n'],
        code: 0,
        stdout:
          'p84370\nf12\nn/private/tmp/claude-502/s/839956984710/scratchpad/ka\nf13\nn->0x24211edaf539ff0f\n' +
          'f14\nn/private/tmp/claude-502/s/839956984710/scratchpad/ka\nf18\nn->0x224e29e9274b7eb2\n',
      },
      client: {
        args: ['/usr/sbin/lsof', '-a', '-p', '84373', '-U', '-F', 'n'],
        code: 0,
        stdout:
          'p84373\nf1\nn->0xf064c155dc6cdcf8\nf12\nn/private/tmp/claude-502/s/839956984710/scratchpad/kb\n' +
          'f13\nn->0x14c0e40d4fc95033\n',
      },
      none: { args: ['/usr/sbin/lsof', '-a', '-p', '999999', '-U', '-F', 'n'], code: 1, stdout: '' },
    },
  },
} as const
