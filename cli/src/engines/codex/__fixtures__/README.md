# Codex fixtures

## A question queued while Codex works (#5520)

Every `async-question-*` file comes from a real Codex on macOS (arm64), or on Windows for the `-windows` ones, in a
throwaway `HOME` and `CODEX_HOME`, with a fake key, no sign-in, and the local model stub
(`cli/evals/dial-skill/lib/codexStub.ts`) on 127.0.0.1. Home paths are written `<tmp>`. The questions and options are
the stub's own.

- `async-question-<state>-0.175.0-100x30.txt`, `-80x24.txt`: codex-cli 0.175.0 (`codex --no-daemon`), the pane captured
  with its escapes after each step; the reader strips them.
- `async-question-queued-two-in-one-call-background-terminal-*-0.175.0-80x24.txt`: codex-cli 0.175.0 under Harness,
  the same stub running `sleep` while its two questions wait, the pane captured as text, with no escapes: the working
  line ends `· 1 background terminal running · /ps to …`, cut at the pane's edge.
- `async-question-<state>-0.174.0-100x30.txt`: codex-cli 0.174.0 from npm, the same stub and steps (scenarios
  `twoInOne` and `one`).
- `async-question-hook-{pre,post}-*-0.175.0.json`: one PreToolUse or PostToolUse stdin each, as Codex 0.175.0 passed it
  to a logging hook.
- `async-question-<state>-<version>-windows-100x30.txt`, `async-question-hook-post-*-<version>-windows.json`: the same
  stub and steps on Windows (arm64) through ConPTY, codex-cli 0.175.0 and 0.174.0 (`codex --no-daemon -c
  tui.fullscreen_transcript=false`), in a throwaway `HOME` and `CODEX_HOME` written `<tmp>` and `<home>`.
- `async-question-*countdown*-<version>-*.txt`: codex-cli 0.175.0, and 0.178.0 from npm, the same stub and steps
  (`codex --no-daemon`), the pane captured with its escapes as the queued line counts down, after it, and with the
  question opened and answered during it; the background-terminal ones while the stub runs `sleep`.
- `async-question-rollout-two-in-one-call-0.175.0.jsonl`: three lines of the 0.175.0 rollout: the
  `request_user_input_async` call, its `{"accepted":true}` output and the first `<send_user_message_question_reply>`.

What the captures show:
- 0.174.0 and 0.175.0 draw the same.
- After the first of two answers Codex leaves its view open on the other question; the view left on the last question
  has no `N of M` line.
- Codex closes the view itself after the last answer.
- The spinner and the colours animate.
- Codex starts a 30 s timer for a question it queues, and for its last 20 s draws a countdown after the queued line:
  `? 1 question · 20s` down to `· 1s`, `? 2 questions · Ns` alike. When it ends the plain line comes back: the question
  still waits, nothing is sent to the model and nothing is dropped. Opening the view stops the timer, and the line comes
  back plain. 0.175.0, 0.177.4 and 0.178.0 drew it the same in these runs, and 0.174.0's source has it too
  (`bottom_pane/questions.rs`, `async_questions/state.rs`).
- On Windows the keys are spelled out (`shift+← to answer`, `enter submit   ctrl+] skip   shift+→ main prompt`), no
  rule is drawn round the composer, and the working line can end `· Running hook`.
- 0.174.0 on Windows sent the first of two answers to the model at once (`↪ Re: …`), with nothing under `Messages to be
  submitted…`, and left its view on the other question with no `1 of 2`
  (`answered-first-delivered-view-on-second-0.174.0-windows`). The reader takes those as `sent`, strictly as drawn:
  `↪ Re: <title>` with a blank line right under it, read up from the working line to the turn's prompt or last steer,
  the newest 16 kept, and none once the working line is gone.
- `hooks/list` (`codex app-server`) gives the PostToolUse block with matcher `request_user_input_async` the hash
  `sha256:abd75a0fd827dcb754f309c9083e9e90034af37f5b66c0a1a06f24ed06445af6` on both versions.
