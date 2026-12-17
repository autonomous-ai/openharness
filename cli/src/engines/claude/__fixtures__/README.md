# Claude Code screen captures

Real Claude Code screens, each as the daemon reads a pane: `tmux capture-pane -p -e -J -S -100`, SGR kept.

## Question dialogs (#4872)

Each `question-*` file is Claude Code's AskUserQuestion dialog in its fullscreen renderer, which keeps no history: in a
pane shorter than the dialog, the dialog's top is gone. A dialog is **cut** when its question line is not on screen,
**whole** when it is. Per version and shape there is the tallest cut capture among 12, 14, 16 and 20 rows and the
shortest whole one.

Source: the real Claude Code binary, with an isolated `HOME` (its own `.claude`, `{"tui":"fullscreen"}`), in a private
tmux server, against a local stub of the Messages API that answers the prompt `Q:<scenario> now` with one scripted
AskUserQuestion call. No account, no network. The stub's scenarios:

- `real2`, `real3`, `real4`: `Which cache should the session store use?` (header `Cache`), single choice, the first 2,
  3 or 4 of `Redis`, `Postgres`, `In-process`, `Measure first`, each with a description of about 200 characters.
- `m4n`: `real4`'s options, multiple choice, question `Which caches should the session store try?`.
- `t2r`: two questions, `real4`'s (header `Cache`) and `Which queue should the jobs use?` (header `Queue`, four options
  of the same length).
- `huge`: a question of about 450 characters over four options whose labels wrap and whose descriptions run about 550
  characters.

| File | Claude Code | Renderer | Columns × rows | Scenario | Dialog |
|---|---|---|---|---|---|
| question-2opt-2.1.327-60x16.txt | 2.1.327 | fullscreen | 60 × 16 | real2 | cut |
| question-2opt-2.1.327-60x17.txt | 2.1.327 | fullscreen | 60 × 17 | real2 | whole |
| question-3opt-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | real3 | cut |
| question-3opt-2.1.327-60x22.txt | 2.1.327 | fullscreen | 60 × 22 | real3 | whole |
| question-4opt-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.327-60x27.txt | 2.1.327 | fullscreen | 60 × 27 | real4 | whole |
| question-multi-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.327-60x28.txt | 2.1.327 | fullscreen | 60 × 28 | m4n | whole |
| question-tabs-2.1.327-60x20.txt | 2.1.327 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.327-60x27.txt | 2.1.327 | fullscreen | 60 × 27 | t2r | whole |
| question-2opt-2.1.337-60x16.txt | 2.1.337 | fullscreen | 60 × 16 | real2 | cut |
| question-2opt-2.1.337-60x17.txt | 2.1.337 | fullscreen | 60 × 17 | real2 | whole |
| question-3opt-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | real3 | cut |
| question-3opt-2.1.337-60x22.txt | 2.1.337 | fullscreen | 60 × 22 | real3 | whole |
| question-4opt-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.337-60x27.txt | 2.1.337 | fullscreen | 60 × 27 | real4 | whole |
| question-4opt-2.1.337-80x20.txt | 2.1.337 | fullscreen | 80 × 20 | real4 | cut |
| question-multi-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.337-60x28.txt | 2.1.337 | fullscreen | 60 × 28 | m4n | whole |
| question-tabs-2.1.337-60x20.txt | 2.1.337 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.337-60x27.txt | 2.1.337 | fullscreen | 60 × 27 | t2r | whole |
| question-typed-2.1.337-60x12.txt | 2.1.337 | fullscreen | 60 × 12 | huge, `please look at the logs first` pasted into its free-text row | cut |
| question-2opt-2.1.339-60x12.txt | 2.1.339 | fullscreen | 60 × 12 | real2 | cut |
| question-2opt-2.1.339-60x13.txt | 2.1.339 | fullscreen | 60 × 13 | real2 | whole |
| question-3opt-2.1.339-60x16.txt | 2.1.339 | fullscreen | 60 × 16 | real3 | cut |
| question-3opt-2.1.339-60x19.txt | 2.1.339 | fullscreen | 60 × 19 | real3 | whole |
| question-4opt-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | real4 | cut |
| question-4opt-2.1.339-60x24.txt | 2.1.339 | fullscreen | 60 × 24 | real4 | whole |
| question-multi-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | m4n | cut |
| question-multi-2.1.339-60x26.txt | 2.1.339 | fullscreen | 60 × 26 | m4n | whole |
| question-tabs-2.1.339-60x20.txt | 2.1.339 | fullscreen | 60 × 20 | t2r | cut |
| question-tabs-2.1.339-60x24.txt | 2.1.339 | fullscreen | 60 × 24 | t2r | whole |
| question-huge-2.1.339-60x12.txt | 2.1.339 | fullscreen | 60 × 12 | huge | cut |

2.1.339 scrolls a cut dialog's options under `↑ N more lines` as the person moves down, but never keeps its question
line on screen over them (60 × 12, `real4`, Down pressed three times), so no capture shows a question over a list whose
first option is cut. 2.1.339 names its free-text row `Type something else`; earlier versions `Type something.`

## Other captures

| File | Claude Code | Columns × rows | Shows | From |
|---|---|---|---|---|
| capped-draft-2.1.339-100x27.txt, capped-draft-2.1.339-60x40.txt | 2.1.339 | 100 × 27, 60 × 40 | a long draft in a prompt box capped to the rows it has | #4815 |
| capped-draft-renamed-2.1.339-100x27.txt, capped-draft-renamed-2.1.339-60x40.txt | 2.1.339 | 100 × 27, 60 × 40 | the same, in a renamed session | #4834 |
| multiline-draft-dialog-words-2.1.339-100x30.txt | 2.1.339 | 100 × 30 | a draft whose rows read as a dialog's words | #4820 |
| tall-draft-bypass-2.1.337-60x12.txt | 2.1.337 | 60 × 12 | the visible rows of a draft taller than the pane, classic renderer, bypass mode: its footer wrapped, `◐ medium · /effort` on a row of its own (captured as the question dialogs above, its `❯` row left in the history) | #4872 |
| renamed-session-2.1.317-120.txt, renamed-session-2.1.317-60.txt | 2.1.317 | 120, 60 columns | a renamed session's prompt box | #2786 |
| usage-limit-menu-2.1.346-100x30.txt, usage-limit-menu-2.1.346-80x24.txt, usage-limit-menu-2.1.346-60x20.txt | 2.1.346 | 100 × 30, 80 × 24, 60 × 20 | the menu Claude Code draws as a turn ends on a weekly usage limit (`What do you want to do?`, Enter picks), classic renderer | #5324 |
| autoblock-2.1.347-100x30.txt, autoblock-ticked-2.1.347-100x30.txt, autoblock-2.1.347-60x30.txt | 2.1.347 | 100 × 30, 60 × 30 | Claude Code's own safety prompt on `rm -rf "$X"/*` in bypass mode, never answered: a `│` reason and a `⚠ … will automatically block this request in 2:00, …` notice whose clock ticks each second; the two 100-column captures are two ticks (2:00, 1:57) of one dialog, and at 60 columns the clock starts the notice's second line (1:56). Captured with `-S -60` | #5599 |

The usage-limit captures come from the same binary, `HOME` and private tmux server, signed in with a stub subscription
token, against a stub that answers every message request `429` with a subscription's unified-limit headers: status
`rejected`, representative claim `seven_day`, reset 80 hours ahead, `TZ=UTC`. A five-hour limit at that version arms an
automatic continue instead, under a ready prompt box, and draws this menu only for `/rate-limit-options`. The banner's
working folder is written `~/work`.

## Launch dialogs (#5479)

| File | Claude Code | Columns × rows | Shows |
|---|---|---|---|
| trust-2.1.347-100x30.txt, trust-2.1.347-80x24.txt, trust-2.1.347-60x20.txt | 2.1.347 | 100 × 30, 80 × 24, 60 × 20 | the folder's trust (`Quick safety check: …`, `No, exit` highlighted), in a folder Claude Code has not seen |
| sign-in-2.1.347-100x30.txt, sign-in-2.1.347-80x24.txt, sign-in-2.1.347-60x20.txt | 2.1.347 | 100 × 30, 80 × 24, 60 × 20 | the login method (`Select login method:`), in a home with no sign-in |

Source: the installed Claude Code binary, launched fresh at each size in a private tmux server, with a throwaway `HOME`
and `CLAUDE_CONFIG_DIR` and nothing signed in; nothing is sent to a model. The login method follows the theme picker,
taken at its default. For the trust dialog the throwaway config marks onboarding done, so the folder's trust comes
first. Each dialog was left with Esc or Ctrl-C, never answered. The working folder is written `<home>/work`. At 60
columns the trust question wraps after `created or one`.
