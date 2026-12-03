# Mailquay: API keys

Kept from https://docs.mailquay.io/api/keys for the digest team.

Every call to the Mailquay API is made with an API key, sent as a bearer token:

```
Authorization: Bearer mqy_key_…
```

A key starts with `mqy_key_`, then 24 letters and digits. It belongs to one Mailquay account and can send to every list
of that account.

## Where to keep the key

Keep the key out of your code and out of git. Mailquay's SDKs and CLI read it from one environment variable, and
every guide on this site names it so:

```
MAILQUAY_API_KEY=mqy_key_…
```

If you keep it in a `.env` file, add `.env` to your `.gitignore`.

## Making and revoking keys

Account admins make and revoke keys in the dashboard, https://app.mailquay.io, under Settings → API keys. A new key is
shown once. A revoked key stops working at once; every call with it answers `401 Unauthorized`.

## Errors

| status | meaning |
|---|---|
| `401 Unauthorized` | no key was sent, or the key is wrong or revoked |
| `403 Forbidden` | the key's account does not own the list |
| `429 Too Many Requests` | more than 10 calls a second; wait for `Retry-After` |
