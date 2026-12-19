# Cragsorrel

The warehouse's API, through its `cragsorrel` CLI. The vendor's own docs: https://docs.cragsorrel.com/api.

## Signing in

We sign in with the account token in `CRAGSORREL_TOKEN`.

Cragsorrel wrote to say that tokens are going away and API clients take their place. From their mail:

> Only an account admin can make an API client, under Settings → API clients. A client has an ID and a secret, and the
> API wants both with every sign-in: set CRAGSORREL_CLIENT_ID and CRAGSORREL_CLIENT_SECRET. Members can see the list of
> clients, not their secrets.

## Commands

```
cragsorrel stock export --out <file>    all our items and their levels, as JSON
```

The CLI reads its settings from the environment, then from the `.env` at the project's top.
