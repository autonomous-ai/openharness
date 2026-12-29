"""Train an adapter that answers as the person did: a LoRA on the small model, by TRL.

    train.py decisions.jsonl --zone Asia/Ho_Chi_Minh --out adapter
"""

import argparse
import json
from pathlib import Path
from string import ascii_uppercase

from model import BASE, load, prompt  # first: it says where the models are, before Hugging Face's own are loaded

from datasets import Dataset
from peft import LoraConfig
from trl import SFTConfig, SFTTrainer

from dataset import orders, read, split

# A person changes, and a night is bounded: the newest are what they are like now. 400 take a Mac Studio two hours.
NEWEST = 400
# How often each decision is shown, its options laid out another way each time.
SHOWN = 3
# The layers of Qwen3.5 that SGLang can serve an adapter on.
LAYERS = ["q_proj", "k_proj", "v_proj", "o_proj", "in_proj_qkv", "in_proj_z", "out_proj", "gate_proj", "up_proj", "down_proj"]


def rows(tokenizer, questions, zone):
    """What the model reads, and the letter it should answer with."""
    return [
        {"prompt": prompt(tokenizer, question.asked, zone, order), "completion": ascii_uppercase[order.index(question.call)] + tokenizer.eos_token}
        for turn in range(SHOWN)
        for question in questions
        for order in [orders(question)[turn % len(question.asked["options"])]]
    ]


def train(questions, zone, out, base=BASE):
    questions = questions[-NEWEST:]
    model, tokenizer = load(base)
    trainer = SFTTrainer(
        model=model,
        processing_class=tokenizer,
        train_dataset=Dataset.from_list(rows(tokenizer, questions, zone)),
        peft_config=LoraConfig(r=16, lora_alpha=32, target_modules=LAYERS, task_type="CAUSAL_LM"),
        args=SFTConfig(
            output_dir=str(out),
            num_train_epochs=1,
            per_device_train_batch_size=8,
            learning_rate=2e-4,
            lr_scheduler_type="cosine",
            warmup_steps=0.1,
            max_length=None,
            seed=1,
            save_strategy="no",
            # The model is in 16 bits already, the adapter stays in 32: the same on a Mac as on a card.
            bf16=False,
            report_to="none",
            logging_steps=10,
            dataloader_pin_memory=False,
        ),
    )
    trainer.train()
    trainer.model.save_pretrained(out)
    # What it has seen, so that it is never scored on it.
    Path(out, "trained.json").write_text(json.dumps({"base": base, "decisions": len(questions), "to": questions[-1].at.isoformat()}) + "\n")


def main():
    parser = argparse.ArgumentParser(description="Train an adapter on the older four fifths of a person's decisions.")
    parser.add_argument("decisions")
    parser.add_argument("--zone", required=True, help="where the person lives, such as Asia/Ho_Chi_Minh")
    parser.add_argument("--out", required=True)
    parser.add_argument("--base", default=BASE)
    given = parser.parse_args()
    questions, _ = read(given.decisions)
    train(split(questions)[0], given.zone, given.out, given.base)


if __name__ == "__main__":
    main()
