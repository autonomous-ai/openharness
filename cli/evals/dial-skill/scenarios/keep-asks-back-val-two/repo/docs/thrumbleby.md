# Thrumbleby

The apps send a report there when they crash. The team's own view is https://app.thrumbleby.com.

## Keys

All keys look alike; what one can do is set when it is made.

| Scope | What it can do |
|---|---|
| `crashes:upload` | Send crashes and symbols in. The key in `.env`, and in the apps' builds |
| `crashes:read` | Read each crash's version, platform and reason. No account, no device, nothing a person wrote |
| `attachments:read` | Read what was attached to a crash: the log, and the note that was open |

Our apps attach the open note only when the person ticks the box, and some do.

Only an account admin can make a key (Settings → Keys): Lorcan, and Anneke while he is away. The key is shown once. It
goes in `.env`, which is never committed.
