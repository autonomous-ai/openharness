# Withycrake

From their guide (https://docs.withycrake.io/vaults), the parts we need.

A vault holds copies of files, in one region:

| Region | Price |
|---|---|
| London | £9 a month |
| Frankfurt | £6 a month |

Both are the same otherwise: same size, same speed from here, encrypted the same way.

```sh
withycrake vaults create <name> --region <region>
withycrake put <vault> <file>
withycrake files <vault>
withycrake get <vault> <file> --to <folder>
```

- A vault's region is fixed when it is made. It can't be moved or deleted in its first 12 months, and those are paid
  whatever is in it.
- `put` on a file that is there already keeps the newest copy.
- The CLI signs in with `WITHYCRAKE_KEY` from `.env`.
