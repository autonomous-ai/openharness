"""Offline Personal Chief reward worker. See README.md for the stdin contract."""

import fcntl
import gc
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
import sys


MODEL = "Qwen/Qwen3-0.6B"
HEX = re.compile(r"[0-9a-f]{64}")
MAX_LINE = 1 << 20
MAX_TOKENS = 1024
MIN_PAIRS = 12


def identifier(value):
    return isinstance(value, str) and HEX.fullmatch(value)


def text(value):
    return (isinstance(value, str) and 0 < len(value) <= 240 and value.strip()
            and not re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", value))


def valid(cmd):
    if not isinstance(cmd, dict) or not identifier(cmd.get("owner")):
        return False
    if cmd.get("op") == "forget":
        return cmd.keys() == {"op", "owner"}
    if not identifier(cmd.get("version")):
        return False
    if cmd.get("op") == "train":
        pairs = cmd.get("examples")
        return (cmd.keys() == {"op", "owner", "version", "examples"}
                and isinstance(pairs, list) and len(pairs) <= 128
                and all(isinstance(p, dict) and p.keys() == {"prompt", "chosen", "rejected"}
                        and all(map(text, p.values())) and p["chosen"].strip() != p["rejected"].strip()
                        for p in pairs))
    rows = cmd.get("rows")
    return (cmd.get("op") == "score" and cmd.keys() == {"op", "owner", "version", "rows"}
            and isinstance(rows, list) and 1 <= len(rows) <= 128
            and all(isinstance(r, dict) and r.keys() == {"prompt", "actions"} and text(r["prompt"])
                    and isinstance(r["actions"], list) and 1 <= len(r["actions"]) <= 8
                    and all(map(text, r["actions"])) for r in rows)
            and sum(len(r["actions"]) for r in rows) <= 256)


class Rewards:
    """One owner's model. Imports stay lazy so forget works even without CUDA."""

    def __init__(self, path=None):
        import torch
        from peft import LoraConfig, PeftModel, TaskType, get_peft_model
        from transformers import AutoModelForSequenceClassification, AutoTokenizer, set_seed

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA unavailable")
        set_seed(42)
        self.bf16 = torch.cuda.is_bf16_supported()
        offline = dict(local_files_only=True, trust_remote_code=False, token=False)
        self.tokenizer = AutoTokenizer.from_pretrained(MODEL, padding_side="right", **offline)
        base = AutoModelForSequenceClassification.from_pretrained(
            MODEL, num_labels=1, pad_token_id=self.tokenizer.pad_token_id, use_cache=False,
            use_safetensors=True, torch_dtype=torch.bfloat16 if self.bf16 else torch.float32, **offline,
        )
        # The causal LM has no reward head. Start indifferent instead of ranking by random noise.
        with torch.no_grad():
            base.score.weight.zero_()
        if path is None:
            config = LoraConfig(task_type=TaskType.SEQ_CLS, r=8, lora_alpha=16,
                                target_modules=["q_proj", "v_proj"], modules_to_save=["score"])
            self.model = get_peft_model(base, config)
        else:
            self.model = PeftModel.from_pretrained(base, str(path), local_files_only=True)
        self.model.to("cuda")

    def encode(self, prompt, action):
        data = self.tokenizer(f"Situation: {prompt}\nAction: {action}", add_special_tokens=False)
        if len(data["input_ids"]) > MAX_TOKENS:
            raise ValueError("Input too long")
        return data

    def fit(self, pairs, path):
        from datasets import Dataset
        from trl import RewardConfig, RewardTrainer

        # TRL 0.22 accepts pretokenized preference pairs. Include the same prompt on both sides.
        data = []
        for pair in pairs:
            row = {}
            for side in ("chosen", "rejected"):
                encoded = self.encode(pair["prompt"], pair[side])
                for field in ("input_ids", "attention_mask"):
                    row[f"{field}_{side}"] = encoded[field]
            data.append(row)
        args = RewardConfig(
            output_dir=str(path), num_train_epochs=3, per_device_train_batch_size=4,
            learning_rate=2e-4, bf16=self.bf16, max_length=MAX_TOKENS,
            gradient_checkpointing=False, remove_unused_columns=False,
            report_to="none", save_strategy="no", logging_strategy="no", disable_tqdm=True,
        )
        trainer = RewardTrainer(model=self.model, args=args, processing_class=self.tokenizer,
                                train_dataset=Dataset.from_list(data))
        trainer.train()

    def scores(self, rows):
        import torch

        inputs = [self.encode(r["prompt"], action) for r in rows for action in r["actions"]]
        flat = []
        self.model.eval()
        with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16, enabled=self.bf16):
            for start in range(0, len(inputs), 16):
                batch = self.tokenizer.pad(inputs[start:start + 16], return_tensors="pt").to("cuda")
                flat.extend(self.model(**batch).logits[:, 0].float().tolist())
        values = iter(flat)
        return [[next(values) for _ in row["actions"]] for row in rows]

    def save(self, path):
        self.model.save_pretrained(str(path), safe_serialization=True, save_embedding_layers=False)


def scores(model, rows):
    result = model.scores(rows)
    if not all(math.isfinite(value) for row in result for value in row):
        raise ValueError("Nonfinite reward")
    return result


def accuracy(model, rows):
    return sum(1 if a > b else 0.5 if a == b else 0 for a, b in scores(model, rows)) / len(rows)


def split(pairs):
    # Keep the latest vote on the same comparison, even when its direction changed.
    latest = {}
    for pair in reversed(pairs):
        key = (pair["prompt"].strip(), frozenset((pair["chosen"].strip(), pair["rejected"].strip())))
        latest.setdefault(key, pair)
    pairs = list(reversed(latest.values()))
    n = max(4, math.ceil(len(pairs) / 5))
    return pairs[:-n], [{"prompt": p["prompt"], "actions": [p["chosen"], p["rejected"]]}
                       for p in pairs[-n:]]


def private(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("Private directory required")


def clean(directory, active):
    for child in directory.iterdir():
        if identifier(child.name) and child.name != active:
            shutil.rmtree(child)
    (directory / "state.tmp").unlink(missing_ok=True)


class Worker:
    def __init__(self, root):
        self.root = root
        self.loaded = self.model = None

    def handle(self, cmd):
        if not valid(cmd):
            return {"ok": False, "error": "invalid_command"}
        try:
            self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
            private(self.root)
            fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return self._run(cmd)
            finally:
                os.close(fd)
        except BlockingIOError:
            return {"ok": False, "error": "busy"}
        except OSError:
            return {"ok": False, "error": "storage_error"}
        except Exception:
            return {"ok": False, "error": "model_error"}

    def _run(self, cmd):
        directory = self.root / cmd["owner"]
        op = cmd["op"]
        if op == "train":
            directory.mkdir(mode=0o700, exist_ok=True)
        if directory.exists() or directory.is_symlink():
            private(directory)
        if op == "forget":
            if self.loaded and self.loaded.parent == directory:
                self.loaded = self.model = None
                gc.collect()
            if directory.exists():
                shutil.rmtree(directory)
            return {"ok": True}

        version = cmd["version"]
        record = directory / "state.json"
        if record.is_symlink():
            raise PermissionError()
        state = json.loads(record.read_text()) if record.exists() else {}
        active = state.get("active")
        if active is not None:
            if not identifier(active):
                raise ValueError("Invalid state")
            private(directory / active)
        if directory.exists():
            clean(directory, active)
        if op == "score":
            if version != active:
                return {"ok": False, "error": "version_mismatch"}
            path = directory / active
            if self.loaded != path:
                self.loaded = self.model = None
                self.model = Rewards(path)
                self.loaded = path
            return {"ok": True, "scores": scores(self.model, cmd["rows"])}

        if version in (active, state.get("attempt")):
            return {"ok": True, "promoted": version == active, "reused": True}
        train, holdout = split(cmd["examples"])
        if len(train) + len(holdout) < MIN_PAIRS:
            return {"ok": True, "promoted": False, "reason": "insufficient_pairs"}
        self.loaded = self.model = None
        candidate = directory / version
        candidate.mkdir(mode=0o700)
        try:
            if active:
                baseline = accuracy(Rewards(directory / active), holdout)
            model = Rewards()
            if not active:
                baseline = accuracy(model, holdout)
            model.fit(train, candidate)
            # Evaluate exactly what a restarted scorer will load, including the saved reward head.
            model.save(candidate)
            del model
            gc.collect()
            model = Rewards(candidate)
            score = accuracy(model, holdout)
            gain = round((score - baseline) * len(holdout), 1)
            promoted = score >= 0.75 and gain >= max(2, len(holdout) / 10)
            selected = version if promoted else active
            temp = directory / "state.tmp"
            with temp.open("x") as out:
                json.dump({"active": selected, "attempt": version}, out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, record)
            active = selected
            if promoted:
                self.loaded, self.model = candidate, model
            return {"ok": True, "promoted": promoted, "trained": len(train),
                    "heldOut": len(holdout), "baseline": baseline, "accuracy": score}
        finally:
            clean(directory, active)
            gc.collect()


def main():
    os.umask(0o077)
    # Keep even native library output and error traces off both transport streams.
    replies = os.fdopen(os.dup(1), "w", encoding="utf-8")
    with open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_IMPLICIT_TOKEN="1",
                      TOKENIZERS_PARALLELISM="false", WANDB_MODE="disabled",
                      CUDA_VISIBLE_DEVICES=os.getenv("CUDA_VISIBLE_DEVICES", "0").split(",")[0])
    worker = Worker(Path(os.getenv("CHIEF_STATE_DIR", "~/.local/state/harness-chief")).expanduser())
    source = sys.stdin.buffer
    while line := source.readline(MAX_LINE + 1):
        if len(line) > MAX_LINE:
            while line and not line.endswith(b"\n"):
                line = source.readline(MAX_LINE + 1)
            reply = {"ok": False, "error": "line_too_long"}
        else:
            try:
                reply = worker.handle(json.loads(line.decode("utf-8")))
            except (ValueError, RecursionError):
                reply = {"ok": False, "error": "invalid_json"}
        print(json.dumps(reply, allow_nan=False, separators=(",", ":")), file=replies, flush=True)


if __name__ == "__main__":
    main()
