# @kelpmail/emulator

Kelpmail's inbound API on your own machine, for local development. No account, no network: the emulator runs on
`localhost` and delivers only to the route you give it.

```
kelpmail-emulator --route http://localhost:3000/inbound [--port 4610]
```

- Open the emulator's page in a browser (port 4610 unless you pass `--port`), fill in a message and press Send. The
  emulator posts it to your route exactly as Kelpmail would, with a `Kelpmail-Signature` header.
- Point your app's Kelpmail API base at the emulator (`http://localhost:4610` by default) so its acknowledgements land
  here; the page shows which messages were acknowledged.

## The local signing secret

The emulator signs every delivery with one fixed secret, `kpm_sec_FwE2VxqxPunfwXBbu88RYmT9`, and accepts it as the
bearer token of API calls. Use it as your app's signing secret in local development. It is the same on every machine
and opens nothing at Kelpmail; your production route has its own secret, shown in the dashboard under
Inbound → Routes → Signing secret.

## Endpoints

| method | path | what |
|---|---|---|
| GET | `/` | the page: send a message, see deliveries |
| POST | `/send` | deliver a message (form fields `from`, `to`, `subject`, `text`) |
| POST | `/v1/inbound/messages/{id}/ack` | acknowledge a delivered message |
| GET | `/v1/health` | `{"ok":true}` |

Full docs:

- https://docs.kelpmail.io/emulator
