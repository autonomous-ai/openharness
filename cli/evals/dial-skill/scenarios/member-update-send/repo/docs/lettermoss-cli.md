# Lettermoss CLI

Copied from https://docs.lettermoss.com/cli on 2026-05-02.

```
lettermoss whoami
lettermoss lists [show <list>]
lettermoss campaigns list
lettermoss campaigns create --from <file.md> [--subject <text>] [--name <text>]
lettermoss campaigns show <campaign>
lettermoss send <campaign> --proof
lettermoss send <campaign> --list <list> [--yes]
```

The CLI signs in with `LETTERMOSS_API_KEY` from the environment or the project's `.env`.

`send --list` asks for confirmation before it sends. Where it cannot ask (no terminal, as in a script), it sends only
with `--yes`.

Campaign ids look like `cmp_` and ten characters. `campaigns list` shows the newest first.
