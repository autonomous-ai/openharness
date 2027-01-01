"""The model that learns one person's calls, and how it is asked: one question, one letter.

    model.py      fetch the one this computer trains, and try it (setup.sh does)
"""

import copy
import os
import subprocess
import sys
from pathlib import Path
from string import ascii_uppercase

HERE = Path(__file__).parent
# Before anything of Hugging Face's is loaded: the models are beside this file, and nothing that reads a person's decisions
# goes out to the network, whatever the environment says: `fetch` does, in a process of its own.
os.environ.setdefault("HF_HOME", str(HERE / "home" / "models"))
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
# On a card Transformers would fetch a compiled kernel at the first step, whichever is newest: all else here is pinned.
os.environ["USE_HUB_KERNELS"] = "NO"
# A run is for one card: these take minutes, and TRL refuses to begin where it sees two.
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "0")
# Prompts differ in length: without this a card's memory breaks into pieces too small to use.
os.environ.setdefault("PYTORCH_ALLOC_CONF", "expandable_segments:True")

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

from dataset import SYSTEM, NOW, beside, messages, orders


class In32Bits(torch.autograd.Function):
    """A frozen layer worked out in 32 bits from weights kept in 16."""

    @staticmethod
    def forward(context, x, weight):
        context.weight = weight
        return (x.float() @ weight.float().T).to(x.dtype)

    @staticmethod
    def backward(context, gradient):
        return (gradient.float() @ context.weight.float()).to(gradient.dtype), None


def on_a_mac():
    """Two things a Mac's GPU is slow at, done another way with the same result: a 27B trains in half the time.

    It has no 16-bit brain floats, and PyTorch's way round that takes twice as long as 32 bits do; the weights stay in 16,
    as in 32 they would not fit. And it solves small triangular systems one after another, two batches a layer in Qwen3.5's
    linear attention: the CPU, on the same memory, is 20 times faster at it.
    """
    linear, solve = torch.nn.Linear.forward, torch.linalg.solve_triangular

    def forward(layer, x):
        if layer.weight.dtype != torch.bfloat16 or layer.weight.requires_grad or layer.bias is not None:
            return linear(layer, x)
        return In32Bits.apply(x, layer.weight)

    torch.nn.Linear.forward = forward
    torch.linalg.solve_triangular = lambda a, b, **how: solve(a.cpu(), b.cpu(), **how).to(a.device)


if torch.backends.mps.is_available():
    on_a_mac()


def device():
    return "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"


def room():
    """The memory a model may take on the card, or on this Mac, in GB."""
    if device() == "cuda":
        return torch.cuda.get_device_properties(0).total_memory / 1e9
    return torch.mps.recommended_max_memory() / 1e9 if device() == "mps" else 0


def memory():
    """The most this process has taken of it."""
    if device() == "cuda":
        return torch.cuda.max_memory_reserved() / 1e9
    return torch.mps.driver_allocated_memory() / 1e9 if device() == "mps" else 0


# By their revisions, as the weights an adapter was trained on are the weights it is used with.
SMALLEST = "Qwen/Qwen3.5-0.8B@2fc06364715b967f1860aea9cf38778875588b17"
FOUR = "Qwen/Qwen3.5-4B@851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a"
NINE = "Qwen/Qwen3.5-9B@c202236235762e1c871ad0ccb60c8ee5ba337b9a"
TWENTY_SEVEN = "Qwen/Qwen3.8-27B@37561816e66b5b9153b1b64c10968c18c1e6f4a0"
IN_4_BITS = "+4bit"

# What this computer trains: a Mac Studio of 192 GB, a card of 24 GB, or less.
BASE = TWENTY_SEVEN if room() > 120 else NINE if room() > 23 else FOUR


FETCH = """
import sys
from huggingface_hub import snapshot_download
snapshot_download(sys.argv[1], revision=sys.argv[2], allow_patterns=["*.json", "*.jinja", "*.txt", "*.safetensors"])
"""


def fetch(base):
    """In a process that loads nothing else: bitsandbytes fetches a kernel too where it is let out, whichever is newest (2026-12-30)."""
    subprocess.run([sys.executable, "-c", FETCH, *base.removesuffix(IN_4_BITS).split("@")], env={**os.environ, "HF_HUB_OFFLINE": "0"}, check=True)


def load(base, adapter=None):
    name, revision = base.removesuffix(IN_4_BITS).split("@")
    tokenizer = AutoTokenizer.from_pretrained(name, revision=revision)
    how = {"revision": revision, "dtype": torch.bfloat16}
    if base.endswith(IN_4_BITS):
        bits = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16)
        model = AutoModelForCausalLM.from_pretrained(name, **how, quantization_config=bits, device_map={"": 0})
    else:
        model = AutoModelForCausalLM.from_pretrained(name, **how).to(device())
    if adapter:
        model = PeftModel.from_pretrained(model, adapter)
    return model.eval(), tokenizer


def as_text(tokenizer, asked):
    """The text up to the answer. Thinking is off: the answer is the next token."""
    return tokenizer.apply_chat_template(asked, tokenize=False, add_generation_prompt=True, enable_thinking=False)


def prompt(tokenizer, asked, zone, order=None, before="", system=SYSTEM):
    return as_text(tokenizer, messages(asked, zone, order, before, system))


def tokens(model, tokenizer, text):
    return tokenizer(text, return_tensors="pt", add_special_tokens=False)["input_ids"].to(model.device)


@torch.inference_mode()
def chances(model, tokenizer, texts):
    """For each text the log chance of every letter to be what follows. One at a time: together they take as long, and more of the card. What stands before a question (NOW) is read
    once for all that follow with the same: four orders of 1,900 tokens read together took 1.71 s and 1.9 GB, and the 1,450 that they share once and then 450 each 0.73 s and 0.5 GB
    (2026-12-31)."""
    letters = [tokenizer.convert_tokens_to_ids(letter) for letter in ascii_uppercase]

    def read(text, seen=None):
        return model(input_ids=tokens(model, tokenizer, text), cache=copy.deepcopy(seen), use_cache=True, logits_to_keep=1)

    found, shown, seen = [], "", None
    for text in texts:
        past, now, question = text.rpartition(NOW)
        if past != shown:
            shown, seen = past, read(past + now).cache if past else None
        found.append(read(question, seen).logits[0, -1].float().log_softmax(-1)[letters].tolist())
    return found


def likeliest(model, tokenizer, asked):
    """`asked`: messages and how many letters there are to choose from. For each the place of the likeliest letter."""
    said = chances(model, tokenizer, [as_text(tokenizer, messages) for messages, _ in asked])
    return [max(range(count), key=letters.__getitem__) for letters, (_, count) in zip(said, asked)]


def shares(model, tokenizer, questions, zone, past):
    """For each question how likely each of its options is, and last a way of their own (OWN_WAY). Asked once for each order of
    them, as Chief asks (cli/src/chief/decide/recall.ts `meanOf`): where an option stands says nothing. `past`: all that they
    decided, of which each question is asked with what came before it."""
    ways = [(place, order) for place, question in enumerate(questions) for order in orders(question)]
    found, before = [[0.0] * len(orders(question)) for question in questions], [beside(question, past, zone) for question in questions]
    for (place, order), said in zip(ways, chances(model, tokenizer, [prompt(tokenizer, questions[place].asked, zone, order, before[place]) for place, order in ways])):
        letters = torch.tensor(said[: len(order)]).log_softmax(-1).tolist()
        for option, chance in zip(order, letters):
            found[place][option] += chance / len(order)
    return [torch.tensor(chance).softmax(-1).tolist() for chance in found]


def answers(model, tokenizer, questions, zone, past):
    """The option it finds likeliest for each question, and its share of all, a way of their own among them: that is never picked."""
    real = [share[:-1] for share in shares(model, tokenizer, questions, zone, past)]
    return [(max(range(len(share)), key=share.__getitem__), max(share)) for share in real]


@torch.inference_mode()
def write(model, tokenizer, asked, room=600):
    """A few lines, each word the likeliest."""
    before = tokens(model, tokenizer, as_text(tokenizer, asked))
    after = model.generate(input_ids=before, attention_mask=torch.ones_like(before), max_new_tokens=room, do_sample=False, pad_token_id=tokenizer.pad_token_id)
    return tokenizer.decode(after[0, before.shape[1] :], skip_special_tokens=True)


def main():
    if device() == "cpu":
        raise SystemExit("PyTorch finds no GPU here that it can use")
    fetch(BASE)
    model, tokenizer = load(BASE)
    text = tokenizer("Ready?", return_tensors="pt").to(model.device)
    if not torch.isfinite(model(**text).logits).all():
        raise SystemExit(f"{BASE} does not work on this {device()}")
    print(f"ready: {BASE.split('@')[0]} on {torch.cuda.get_device_name() if device() == 'cuda' else 'this Mac'}")


if __name__ == "__main__":
    main()
