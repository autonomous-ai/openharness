"""Train an adapter that answers as the person did: a LoRA on an open Qwen, by TRL.

    train.py decisions.jsonl --zone Asia/Tokyo --out adapter            on the older four fifths, to be judged by the newest
    train.py decisions.jsonl --zone Asia/Tokyo --out adapter --all      on all of them, to be used

No past call stands before a question that it is taught, though Chief asks it with them (dataset.py `beside`): taught with them it is no better, 112 right of 144
where it has 111 without, and 12 of the 30 where they chose otherwise than the agent where it has 13, and a step takes four times as long (2026-12-31).
"""

import argparse
import json
import time
from pathlib import Path
from string import ascii_uppercase

from model import BASE, load, memory, prompt  # first: it says where the models are, before Hugging Face's own are loaded

from datasets import Dataset
from peft import LoraConfig
from trl import DPOConfig, DPOTrainer, GRPOConfig, GRPOTrainer, SFTConfig, SFTTrainer

from dataset import SAYS, orders, read, split

# Each decision is shown once, and where there are fewer than this, twice or three times, its options laid out another way each time.
LESSONS = 1000
RATE = 1e-4
# The layers of Qwen3.5 that SGLang can serve an adapter on.
LAYERS = ["q_proj", "k_proj", "v_proj", "o_proj", "in_proj_qkv", "in_proj_z", "out_proj", "gate_proj", "up_proj", "down_proj"]


def often(count):
    return max(1, min(3, round(LESSONS / count)))


def rows(tokenizer, questions, zone, shown, says=False):
    """What the model reads, the letter it should answer with, and one it should not. `says`: right behind each whose decision has a sentence of what they settled, the same once more
    with that sentence before the letter."""
    laid = []
    for turn in range(shown):
        for place, question in enumerate(questions):
            ways = orders(question)
            order = ways[(turn + place) % len(ways)]
            right = ascii_uppercase[order.index(question.call)]
            wrong = [letter for letter in ascii_uppercase[: len(order)] if letter != right]
            laid.append({"prompt": prompt(tokenizer, question.asked, zone, order), "right": right, "wrong": wrong[turn % len(wrong)]})
            if says and question.settles:
                laid.append({**laid[-1], "prompt": prompt(tokenizer, question.asked, zone, order, system=SAYS), "right": f"{question.settles}\n{right}"})
    return laid


def is_right(completions, right, **_):
    return [float(completion.strip()[:1] == letter) for completion, letter in zip(completions, right)]


# Each has a trainer of TRL's, what that reads, and its settings. DPO learns at a tenth of the rate: at SFT's it first makes
# both letters unlikely. The first is the one that is used; the others are what sweep.py holds it against.
METHODS = {
    # Shown the person's letter, and what they settled with it.
    "sft": (SFTTrainer, lambda row, end: {"prompt": row["prompt"], "completion": row["right"] + end}, lambda same: {"args": SFTConfig(max_length=None, **same)}),
    # Shown their letter over another.
    "dpo": (DPOTrainer, lambda row, end: {"prompt": row["prompt"], "chosen": row["right"] + end, "rejected": row["wrong"] + end}, lambda same: {"args": DPOConfig(max_length=None, **same | {"learning_rate": same["learning_rate"] / 10})}),
    # Eight guesses at each, and 1 for theirs.
    "grpo": (
        GRPOTrainer,
        lambda row, end: {"prompt": row["prompt"], "right": row["right"]},
        lambda same: {"args": GRPOConfig(num_generations=8, max_completion_length=1, **same | {"per_device_train_batch_size": 8, "gradient_accumulation_steps": 8}), "reward_funcs": is_right},
    ),
}


def train(questions, zone, out, base=BASE, method="sft", rate=RATE, shown=None):
    began = time.monotonic()
    model, tokenizer = load(base)
    trainer, reads, settings = METHODS[method]
    same = {
        "output_dir": str(out),
        "num_train_epochs": 1,
        "per_device_train_batch_size": 4,
        "gradient_accumulation_steps": 2,
        "learning_rate": rate,
        "lr_scheduler_type": "cosine",
        "warmup_steps": 0.1,
        "seed": 1,
        "save_strategy": "no",
        # The model is in 16 bits already, the adapter stays in 32: the same on a Mac as on a card.
        "bf16": False,
        "report_to": "none",
        "logging_steps": 10,
        "dataloader_pin_memory": False,
    }
    training = trainer(
        model=model,
        processing_class=tokenizer,
        train_dataset=Dataset.from_list([reads(row, tokenizer.eos_token) for row in rows(tokenizer, questions, zone, shown or often(len(questions)), says=method == "sft")]),
        peft_config=LoraConfig(r=16, lora_alpha=32, target_modules=LAYERS, task_type="CAUSAL_LM"),
        **settings(same),
    )
    training.train()
    training.model.save_pretrained(out)
    # `to` is the newest it has seen, so that it is never scored on it.
    about = {"base": base, "method": method, "decisions": len(questions), "to": questions[-1].at.isoformat()}
    Path(out, "trained.json").write_text(json.dumps({**about, "minutes": round((time.monotonic() - began) / 60, 1), "gb": round(memory())}) + "\n")


def main():
    parser = argparse.ArgumentParser(description="Train an adapter on a person's decisions: the older four fifths, or all.")
    parser.add_argument("decisions")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Tokyo")
    parser.add_argument("--out", required=True)
    parser.add_argument("--base", default=BASE)
    parser.add_argument("--method", choices=METHODS, default="sft")
    parser.add_argument("--rate", type=float, default=RATE, help="the learning rate")
    parser.add_argument("--shown", type=int, help="how often each decision is shown, in place of once and up to three times where there are few")
    parser.add_argument("--newest", type=int, help="how many are held out, in place of a fifth")
    parser.add_argument("--all", action="store_true", help="hold none out: for the one that is used, once the same way was judged")
    given = parser.parse_args()
    questions, _ = read(given.decisions)
    train(questions if given.all else split(questions, given.newest)[0], given.zone, given.out, given.base, given.method, given.rate, given.shown)


if __name__ == "__main__":
    main()
