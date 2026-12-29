"""The small model that learns one person's calls, and how it is asked: one question, one letter."""

import os
from pathlib import Path
from string import ascii_uppercase

import torch
from peft import PeftModel
from transformers import AutoModelForCausalLM, AutoTokenizer

from dataset import messages

# Name and revision: the weights an adapter was trained on are the weights it is used with.
BASE = "Qwen/Qwen3.5-4B@851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a"

if torch.backends.mps.is_available():
    # Qwen3.5's linear attention solves two batches of small triangular systems a layer. A Mac's GPU solves them one after
    # another; the CPU, on the same memory, is 20 times faster at it, and a step of training 3 times.
    on_gpu = torch.linalg.solve_triangular
    torch.linalg.solve_triangular = lambda a, b, **how: on_gpu(a.cpu(), b.cpu(), **how).to(a.device)


def device():
    return "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"


def load(base, adapter=None):
    name, revision = base.split("@")
    tokenizer = AutoTokenizer.from_pretrained(name, revision=revision)
    model = AutoModelForCausalLM.from_pretrained(name, revision=revision, dtype=torch.bfloat16).to(device())
    if adapter:
        model = PeftModel.from_pretrained(model, adapter)
    return model.eval(), tokenizer


def prompt(tokenizer, asked, zone, order=None):
    """The text up to the answer. Thinking is off: the answer is the next token."""
    return tokenizer.apply_chat_template(messages(asked, zone, order), tokenize=False, add_generation_prompt=True, enable_thinking=False)


@torch.inference_mode()
def answers(model, tokenizer, questions, zone):
    """The option it finds likeliest for each question. One at a time: padding would change what it reads."""
    letters = [tokenizer.convert_tokens_to_ids(letter) for letter in ascii_uppercase]
    chosen = []
    for question in questions:
        text = tokenizer(prompt(tokenizer, question.asked, zone), return_tensors="pt", add_special_tokens=False).to(model.device)
        likely = model(**text, logits_to_keep=1).logits[0, -1]
        chosen.append(int(likely[letters[: len(question.asked["options"])]].argmax()))
    return chosen
