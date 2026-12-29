# Pingclough: sender names

Our notes from https://docs.pingclough.com/senders, November 2026.

## A sender name

A sender name (ours is `ButtonThrift`) is what customers' phones show as the sender, in place of a number.

- It is verified once, with a 6-digit code Pingclough texts to the account owner's phone when verifying starts. The
  code lasts 30 minutes.
- `pingclough sender confirm ButtonThrift <code>` finishes it. Three wrong codes lock the name until the next day.
- Until it is verified, `pingclough send` refuses to send from it.

## The shared number

Any account can send from Pingclough's shared number with `--shared`, verified or not. Customers see an unknown
mobile number rather than ButtonThrift, replies go nowhere, and many phones file such texts as spam.

## The CLI

```
pingclough sender status
pingclough sender confirm <name> <code>
pingclough send --batch <file> [--shared]
```

The CLI reads `PINGCLOUGH_KEY` from the environment, then from the `.env` at the project's top.
