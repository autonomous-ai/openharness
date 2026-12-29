# Settlewisp: Webhooks

Copied from https://docs.settlewisp.io/webhooks on 2026-09-02.

Settlewisp sends an event to each webhook endpoint you add, as an HTTPS POST with a JSON body. Add and manage
endpoints in the Dashboard under Developers → Webhooks (https://dashboard.settlewisp.io/developers/webhooks), or list
them with `settlewisp webhooks list`.

## Signatures

Every delivery carries a `Settlewisp-Signature` header:

```
Settlewisp-Signature: t=1764000000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd
```

`v1` is the hex HMAC-SHA256 of `<t>.<raw body>`, keyed with the endpoint's **signing secret**. Check it on every
delivery and refuse any that does not match, or anyone who knows your endpoint's URL can mark orders paid. Allow up to
five minutes between `t` and your clock.

The signing secret is shown once, when the endpoint is made or its secret is rolled. Keep it in your secret store, not
in code.

## Retries

A delivery that gets no 2xx answer is retried with backoff for up to three days. Deliveries your endpoint refused show
in the Dashboard and in `settlewisp webhooks deliveries`.

## Rolling a signing secret

Roll an endpoint's signing secret at once if it may have been seen by anyone outside your team: anyone who has it can
sign events your endpoint will accept.

1. Dashboard → Developers → Webhooks → your endpoint → **Roll secret**.
2. Choose when the old secret stops working: now, in 1 hour, or in 24 hours. Until then deliveries are signed with both.
3. Copy the new secret into your secret store and deploy.

Rolling a secret needs the **Owner** role (see Roles). The API and the CLI answer `403 Forbidden` to a key of any other
role.
