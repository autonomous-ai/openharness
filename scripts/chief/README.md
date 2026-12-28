# Chief reward worker

This is a standalone, offline Linux CUDA process. It reads one UTF-8 JSON command
per line and flushes one JSON reply per line. Run it as a private child of the
trusted coordinator. The coordinator authenticates the owner, masks text and
sets the version to a digest of the complete ordered list of explicit corrections.

## Design

- The coordinator supplies the same owner and version from any paired computer.
  Both are 64 lowercase hex digits. Only the coordinator can write to stdin.
  Run under a dedicated OS user with no credentials or network access.
- A command fits in 1 MiB. Training accepts at most 128 explicit comparisons,
  oldest first. Scoring accepts up to 128 rows, 8 actions each and 256 actions
  total. Each text field is 1–240 characters. Counts and pair accuracies are safe
  to report. Prompts, actions, identifiers and library diagnostics stay out of logs.
- One worker serializes access to a private state root. Each owner gets one
  active adapter and a small record of the last attempt. Training uses a fresh
  base and an in-memory dataset. A candidate stays separate until an atomic
  record replacement selects it. Remove abandoned candidates on the next use.
- Score only the exact active version. On eviction, correction removal or reset,
  stop requesting old versions and send `forget` before retraining. Forget drops
  the owner's weights and record. A missing owner is already forgotten.
- The host keeps its local order on timeouts, errors or a declined promotion.
  It bounds the job lifetime and can restart the worker. This path has no
  daemon dependency, schema migration or client state to roll back.

## Running

Use Python 3.10, torch 2.7.1, transformers 4.55.2, trl 0.22.2, peft 0.17.1 and
datasets 4.0.0 with `Qwen/Qwen3-0.6B` cached locally in safetensors format.
The worker uses the first visible CUDA device. Set `CHIEF_STATE_DIR` to a
dedicated private directory (mode 0700). It defaults to `~/.local/state/harness-chief`.

From this directory, the first command runs the CPU tests with stand-in weights.
The second runs real training, scoring and erasure using only fictional data.

```sh
HARNESS_TEST_WORKERS=4 python3 -B -m unittest discover
CHIEF_STATE_DIR="$(mktemp -d)" python3 worker.py < smoke.jsonl
```

Expect three replies. The first should promote with 25 training pairs and 7
held out. The second should rank `Wait` higher in both rows (first, then second).
The last should be `{"ok":true}`. The fixture tests the pipeline with a simple
preference. It provides no estimate of performance on a person's corrections.

## Protocol

All commands require `op` and `owner`. See [smoke.jsonl](smoke.jsonl) for examples.

- `train` adds `version` and `examples` of `{prompt, chosen, rejected}`. Keep the
  latest direction of each distinct comparison. Fewer than 12 comparisons return
  `promoted:false`. Reserve the newest fifth, rounded up, with a minimum of four.
  Train LoRA and the scalar head using [TRL RewardTrainer](https://huggingface.co/docs/trl/v0.22.2/en/reward_trainer).
  Reload the candidate and compare it with the current adapter on the same
  holdout. Ties count half. The initial base has a zeroed head and scores 50%.
  Promotion needs at least 75% accuracy and a gain of at least two pairs and
  ten percentage points. The reply includes `promoted`, `trained`, `heldOut`,
  `baseline` and `accuracy` (fractions). A repeated active or last attempted
  version returns its promotion decision and `reused:true` without retraining.
- `score` adds `version` and `rows` of `{prompt, actions}`. Returned `scores` match
  both input orders. Larger values rank higher within each row. A version that
  was never promoted or has been replaced returns `version_mismatch`.
- `forget` takes no more fields. It erases the entire owner's state.
- Replies carry `ok`. On failure, `error` is a fixed code. Retry `busy` after
  the existing job finishes. Check storage permissions and capacity for
  `storage_error`, and the local cache and CUDA environment for `model_error`.
