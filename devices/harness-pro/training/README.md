# Chief's training

Each night a person's own model learns from the decisions they made with [Chief](../docs/chief.md#learning), and is used
only once it is right more often than what it replaces. It is a LoRA adapter on a small Qwen, made with Hugging Face TRL and
PEFT. In no Harness build.

```sh
python nightly.py people/dee --zone Asia/Ho_Chi_Minh < decisions.jsonl   # learn, score, keep the better one
python score.py decisions.jsonl                                          # how often Chief's own pick is the person's call
python dataset.py decisions.jsonl                                        # how many decisions there are, and how they divide
```

The tests need no model: `python -m unittest`. `made_up.py` writes the decisions of a person who does not exist.
