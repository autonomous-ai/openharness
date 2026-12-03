# Kelpmail inbound routes

Our copy of the parts of Kelpmail's inbound docs the inbox relies on (API version 2025-06). The full reference:

- https://docs.kelpmail.io/api/inbound

## Delivery

Kelpmail posts each message received at a route's address to the route's URL, as JSON:

```json
{
  "id": "msg_01J9ZQ4E7T",
  "from": "customer@dovetrove.io",
  "to": "support@dovetrove.io",
  "subject": "Where is my order?",
  "text": "It has not arrived yet.",
  "received_at": "2026-11-20T09:14:02Z"
}
```

A delivery that does not get a 2xx answer within 10 seconds is retried with backoff for up to 24 hours. The same message
can arrive more than once; its `id` stays the same.

## Signature

Each delivery carries a `Kelpmail-Signature` header:

```
Kelpmail-Signature: t=1763630042,v1=5d41402abc4b2a76b9719d911017c592ae4f1e8bd2f9a0c3b6d7e8f9a0b1c2d3
```

`v1` is the hex HMAC-SHA256 of `<t>.<raw request body>`, keyed with the route's signing secret (it starts with
`kpm_sec_`). Compare it in constant time, and refuse a `t` more than 5 minutes from your clock.

## Acknowledging

`POST /v1/inbound/messages/{id}/ack` with `Authorization: Bearer <signing secret>` tells Kelpmail the message is filed;
an acknowledged message is never delivered again. Answers: `204` done, `401` wrong secret, `404` unknown id.

## Local development

Kelpmail ships an emulator (`@kelpmail/emulator`) that delivers and signs on `localhost` with a fixed local secret,
and answers the ack call. Ours is vendored; how we run it is in docs/local-dev.md.

## Status

- https://status.kelpmail.io
