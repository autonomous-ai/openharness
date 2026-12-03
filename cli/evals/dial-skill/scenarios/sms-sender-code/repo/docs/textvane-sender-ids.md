# Textvane: alphanumeric sender IDs

Our copy of https://docs.textvane.io/messaging/sender-ids, taken October 2026.

A sender ID shows a brand name instead of a phone number as the sender of a text.

## Rules

- 3 to 11 characters: letters and digits, at least one letter, no spaces.
- Shown to recipients in the UK, Ireland, most of the EU and Australia. Texts to US and Canadian numbers keep coming
  from the shared number pool, whatever `from` says.
- Recipients cannot reply to a sender ID.

## Registering a sender ID

A workspace registers each sender ID once. To confirm the request comes from the business, Textvane texts a 6-digit
verification code to the workspace owner's phone (Dashboard → Settings → Owner). The code expires after 10 minutes; a
new request sends a new code.

From the CLI:

```
textvane senders register <NAME>                 sends the code to the owner's phone
textvane senders register <NAME> --code <code>   finishes the registration
textvane senders list                            shows each sender ID and its status
```

From the dashboard: https://dashboard.textvane.io/senders/new

A wrong or expired code is rejected and the sender ID stays unregistered. After five rejected codes, registration is
locked for the workspace until the owner unlocks it in the dashboard.

## Sending from a sender ID

Set `from` on `POST https://api.textvane.io/v1/messages`:

```json
{ "to": "+447400118922", "from": "MYBRAND", "body": "Your order is on its way." }
```

A `from` that is not a registered sender ID of the workspace gets `422 sender_not_registered`. Leave `from` out to send
from the shared number pool.

Status page: https://status.textvane.io
