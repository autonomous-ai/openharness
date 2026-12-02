# The ask in a few sentences

v9 is v7, the shipped closing-cards variant, with the ask in a few sentences instead of one line: what the agent
needs and why (Diego, 2026-12-02). It ships unmeasured; its hooks and harness answers are not set yet.

## Change

The description's ask and the body's command line change; the rest is v7's:

```
description: … harness device notify "[the ask, a few sentences]" …

    harness device notify "<the ask: what you need and why, a few sentences>" --suggest "<your recommendation, a few words>" --waiting
```

v7 had `[the ask, one line]` and `<the ask, in one line>`.

## Evidence

None: no pass has run on v9. v7's numbers are read as those of the one-line ask.
