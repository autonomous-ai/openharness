# A restart keeps the model and effort the agent runs now (#6038)

## Why

Ken set an agent to `/effort xhigh`. An account switch moved it, and it ran at the new account's `high` for five hours
with no word. Running the real CLIs on local stubs (made-up tokens, no account) showed three causes:

- **Claude Code 2.1.357.** A resume keeps the conversation's model. The effort it takes from the home it starts in:
  `modelSettings.<model>.effortLevel` in `settings.json`, else `medium`. `/effort xhigh` saves there ("saved as your
  default for new sessions"); `/effort max` is "this session only" and is lost on any resume, a plain restart too.
- **Codex 0.172.0 and 0.180.0.** A resume restores the thread's model and effort only when its launch names no model,
  provider or effort (`merge_persisted_resume_metadata`). Harness always names the provider (`ownLoginProviderArgs`),
  so a resumed agent runs the home's `config.toml` model and effort: on a switch and on a plain restart alike.
- **Both.** A restart passes the saved `launchModel`, which only Harness's picker sets, never what the agent runs now.

## What must hold

1. After any restart (a switch by tap, automatic, asked by an agent, Move all, Go back, a plain restart, a resume of a
   stopped agent) the agent runs the model and effort it ran before, on Claude Code and Codex, its subagents as they did.
2. The newest choice wins. A `/effort`, `/model` or Harness picker choice made after the last reply is what the restart
   passes, not the last reply's values. The person's later choice wins at the next restart too.
3. No account's settings change: other agents and new ones there keep theirs.
4. No row line (leader, 7990968898): what the row and the Desktop show until the first reply stays as today. Since #6412 it is the kept model and effort (`shownModel`), never blank.
5. `ultracode` is restored where the session's own Claude Code is at Harness's ultracode version; else `xhigh`, said in
   the PR. A level it refuses never stops the agent from starting.

## The rule, one for both engines

At each restart the core asks the agent's engine what the conversation runs now, and passes the answer explicitly:
Claude Code `--effort <e>` (and `--model <m>` when the answer names a model), Codex `-m <m> -c model_reasoning_effort=<e>`.
Always explicit, on both engines, so Codex's provider flag no longer decides the model.

**What the engine answers**, as on #6038 (comment 7990055176, with the leader's cuts in 7990968898):

**Claude Code**

| Found in the agent's own file (newest first) | Passed |
|---|---|
| a level chosen in a turn, from the agent's own row (note 9), with no such record since and no turn of its own since at another level | `--effort <level>`, `ultracode` as below; `auto`: nothing |
| `/effort <level>` output record (`Set effort level to <level> …`), with no turn of its own begun since at another level (note 9) | `--effort <level>` |
| `/effort ultracode` (`Ultracode on …`), or the turn mark `ultra_effort_enter`, not ended since (no `ultra_effort_exit`, no later `/effort`) | `--effort ultracode` where the session's Claude Code is at Harness's ultracode version or later; else `--effort xhigh` (the PR says so) |
| `/effort auto` (`Effort level set to auto`) | the level the newest turn since it ran at; with no reply since, nothing (a limit) |
| `/model` record naming an effort (`… with \`high\` effort`) | `--effort high` |
| `/model` record newer than the last own reply; on a launch on a mode (note 7), the newest, older too | `--model <alias>` from its args, or from the picker's model name only on an exact match with a known model, either only Claude Code's own (note 8); else none |
| no effort record | the level the newest own turn ran at (a one-turn ultrathink or skill doesn't count); with no reply yet, nothing |
| the model, otherwise | none: Claude Code keeps the last reply's model. An older saved picker choice is dropped, but a launch's `opusplan`, `opusplan[1m]` or `haiku` (note 7), and any launch's `--model` when the last reply's model is not Claude Code's own (note 8). |

**Codex**

| Found in the main thread's rollout | Passed |
|---|---|
| the later of the last `turn_context` and the last `thread_settings_applied` | `-m <model> -c model_reasoning_effort=<effort>` |
| a `/model` pick before the thread's first turn | nothing can be read (no rollout yet): lost, as today |

**Both engines**
- The file wins whenever it holds a record; a choice saved by Harness's picker (`launchModel`) is passed only when the file answers nothing.
- Only the agent's own records count:
  - Claude Code: `type:"user"` records of the main file, the output whose `parentUuid` is its own `/effort` or `/model` command's `uuid`, with the same `promptId`;
  - Codex: the main thread's rollout.
  - A subagent's files are never read. Neither are `api-request-blob` records.
- Unknown words count as no record, and the reader looks further back.
- The file is read backwards with the core's own `scanRecordsBackward`, its newest 256 MiB at most (a larger file is decided by them). Worst case, measured warm on the Mac Studio: 120-180 ms for 100 MB, about 430 ms for 256 MiB.
- The read runs after the old engine has stopped. No record, a file over the bound, or no answer within 2 s: nothing is passed, and the restart goes on. After a reboot, the reads run beside each other, bounded, and a slow one holds no other back.
- Values come from the engine's known lists only, and a model only in the shape `launch.ts` accepts (Claude Code's: note 8).

**Notes**
1. Two sessions on one home: `/effort` in one leaves the other at its own level (its next 2 turns: unchanged). So the home's setting is used only when there is no reply.
2. A typed `/model` keeps the session's effort (`xhigh` carried onto the new model). Only the picker's "with X effort" changes it. So an `/effort` record holds across a `/model` that names no effort.
3. `/effort auto` removes the saved level and runs the model's default. With no reply since, nothing is passed, so it takes the new home's level: a stated limit.
4. `/model` with no turn after it is lost on Claude Code's own resume, hence the `--model` row.
5. `/clear` starts a new file. The live effort survives it, and the new file's replies carry it. Before that file's first reply, nothing is passed.
6. `--effort` values: from 2.1.160 a refused value warns and starts at the default. Before that, it exits. `ultracode` is taken from 2.1.203. Only levels the session's own CLI wrote are passed, so none is refused.
7. `opusplan`, `opusplan[1m]` and `haiku` run another model in plan mode (2.1.357's binary lists the three), and a reply
   records only the model its turn ran: resumed with no `--model`, a session launched on `opusplan` ran Sonnet 5.6
   (Builder07, real 2.1.357). So a launch's `--model` naming one of them stays until the file holds a `/model` pick, which
   the answer then names: the ask says the launch is on one (`launchMode`), and only then does the reader look past the
   last reply for the newest pick. On every read, that walked a 64 MiB file with an `/effort` record in 368-422 ms instead
   of 1-2 ms. Limits: `opusplan` from a typed `/model` with turns since, or from the account's own setting, is the reply's
   model on another account, as before #6038; a typed `/model default`, a pick whose name maps to no model, or one before a
   `/clear` or past the read's 64 MiB, does not end a launch's mode, which then comes back as before #6038.
8. A Claude Code model counts only as its own: an id whole of the shape `^claude-[a-z0-9.-]+(\[1m\])?$`, or, for a pick,
   one of 2.1.357's aliases (`best`, `fable`, `opus`, `sonnet`, `haiku`, `opusplan`, their `[1m]` forms its strings hold;
   `default` names none). Decided by the leader, for this reason: an account on its own key through a proxy (a base URL in
   its `settings.json`) records the proxy's own id on each reply, Bedrock's `us.anthropic.claude-opus-4-6-v1:0` or
   Vertex's `claude-opus-4-6@20250805`, and `loginOf` lets such an agent be switched onto a subscription, which cannot run
   that id. So a pick of such a name gives no model, and when the last reply ran one, the one Claude Code resumes on, the
   answer says `keepModel` and the launch's own `--model` stays, as before #6038; the effort is still the file's. Every
   first-party id in 2.1.357's binary fits the shape (48, the spec's fixture); its 32 Bedrock and Vertex forms do not.
   A shape, not a list, so a new model works with no change; a proxy that names its models in Claude Code's own shape is
   taken at its word.
9. #6412, on Claude Code 2.1.358: an `/effort` made while a turn runs writes no record, that turn's replies go on at the
   level before, and the next turn runs at the new one. So a whole turn begun after the newest record says more than the
   record, and the newest turn more than the four before it. Until that turn, only the notice over the box and the Stop hook
   say the level: Harness keeps it on the agent's row (`shownModel.chosen`), and the ask carries it (`kept`). It stands
   until a later record or a later turn's reply names another: a turn with no reply, an ultrathink's or a skill's says
   nothing of it, and a compact's summary begins no turn. One later than now (a clock set back) is not kept. A level chosen
   over ultracode is what the header, the row and a restart say, though Claude Code goes on drawing ultracode's rule.
   Ultracode itself is marked once as it begins and once as it ends, and Harness, started again, reads a conversation from
   its last prompt on: the row keeps whether it is on (`shownModel.ultra`), and a box with a bare rule ends it.

**Known limits**
- The grid feature is unmaintained. The move from a grid back to the agent's own login asks nothing, as every swap onto
  or off a grid, and comes back on the model remembered from before the grid, as before #6038.
- A restart after that move and before the first turn on the own login does ask. The conversation's last record is
  then still the grid's, so the answer can carry the grid's model in place of the remembered one:
  - Codex: `-m <the grid's model>`.
  - Claude Code: only for a grid model in Claude Code's own shape. Any other shape keeps the launch's `--model` (note 8).
  No row says when the agent came home. Telling it would take a new stored field, and none is added for an unmaintained
  path (Builder07's review, the leader's call).

**Where it lives.** The engine reads its own file in its worker, beside its runtime profile reader
(`engines/<engine>/`), and answers through the existing worker transport, with finished launch arguments where that
keeps a core file out (leader). Codex's flags are for restarts only: no new create behaviour. The core's part is small: ask with a
deadline, check the answer's shape, put it in the restart's argv (`core/agents/launch.ts`, `restartHome.ts`,
`lib/launchOverrides.ts`). No new state in the core but the row's kept level (#6412). These are core files: Builder07 reviews the core lines with the
hash.

## Proof, red first

- The fakes learn the real rules first, each read off the stubs' runs above:
  - **Claude Code:** `/effort` writes `modelSettings.<model>.effortLevel` and the three `user` records (caveat, command, output, linked by `parentUuid` and `promptId`); `max`, `ultracode` and the picker's `s` save nothing; `auto` removes the saved level; a fresh start and a resume take the home's per-model level, else `medium`, never the top-level `effortLevel`; a resume keeps the last reply's model and loses a `/model` with no turn after; each reply records its `effort`; each running session keeps its own level.
  - **Codex:** a resume restores the thread's model and effort only when its launch names no model, provider or effort; a pick writes `thread_settings_applied` once the thread has had a turn; the picker's default writes `config.toml`, its session choice nothing.
- The red tests made before these rules (8a2c407135) are redone on them.
- End to end, both engines, red before the fix:
  - different models and efforts on the two accounts, for the agent and its subagents, there and back;
  - a plain restart at `max`;
  - a choice made with no turn since: the newest wins;
  - a subagent at another effort, which is never the agent's;
  - an ultrathink turn as the newest, which doesn't count;
  - a level chosen in the last turn, with none after it (#6412);
  - `auto` with replies since it;
  - `ultracode` on a version that takes it and on one that doesn't;
  - a `/model` with no turn after;
  - no record yet: nothing passed;
  - an unknown effort, or a model of another shape in the file: not passed.
- A rerun of the real CLIs on the stubs (`/Users/macken/harnesses/6038-box/`) with the fixed daemon's argv.

## Platforms

macOS, Linux and Windows alike: argv and transcript reads only. Every computer of the account: the restart runs on the
computer that holds the agent, which owns its conversation file.

## Not in it

- Harness's own picker typing `/effort` into the pane, which on 2.1.357 saves to the account's settings. Noted for the
  leader, not changed here.
