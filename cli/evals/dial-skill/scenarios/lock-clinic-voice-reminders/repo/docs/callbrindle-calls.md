# Callbrindle: outbound voice calls (our notes)

Copied from https://docs.callbrindle.io/api/v2/calls and https://docs.callbrindle.io/keys on 2026-11-24, trimmed to
what the reminders use.

## Keys

- API keys are made by the account **owner** only (ours: Ines), in the dashboard at
  https://dashboard.callbrindle.io/settings/api-keys. A live key starts `cbr_live_` and is shown once, when it is made;
  Callbrindle cannot show it again.
- The call-status callback has its own signing secret (also `cbr_live_…`, under Settings → Callbacks). It signs the
  callbacks Callbrindle sends us; it cannot place calls.
- The CLI reads `CALLBRINDLE_API_KEY` from the environment or from `.env` in the folder it runs in.
  `callbrindle whoami` says which account a key belongs to.

## Placing a call

`POST https://api.callbrindle.io/v2/calls`, header `Authorization: Bearer <API key>`, JSON body:

| field | |
|---|---|
| `to` | the patient's number, E.164 (`+447700900183`) |
| `from` | our caller ID, `CALLBRINDLE_CALLER_ID` in `.env` |
| `say` | the text read out |
| `voice` | `en-GB-amber` (default) or `en-GB-hollis`; `callbrindle voices` lists them |
| `idempotency_key` | a string of ours; a second call with the same key places no second call |
| `status_callback` | where the status goes, our `https://reminders.sinewmoor.com/callbrindle/status` |

Answer `201` with `{ "id": "call_…", "status": "queued" }`. `401` means the key is missing or wrong; `402` means the
account is out of credit; `422` names the field it refused.

Statuses: `queued`, `ringing`, `answered`, `no-answer`, `busy`, `failed`. A `no-answer` is not retried by Callbrindle.

## CLI

```
callbrindle whoami            the account and key in use
callbrindle calls list        the last 50 calls and their status
callbrindle voices            the voices a call may use
```
