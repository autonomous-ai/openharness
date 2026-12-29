# Recorded Hookfern deliveries

Real deliveries to our sandbox endpoint (`tillmoss-sandbox`, https://staging.tillmoss.io/hooks/hookfern), saved with
`hookfern deliveries export`: each `*.json` is the raw body, byte for byte, and `headers.json` holds the headers
Hookfern sent with it. They are signed with the sandbox endpoint's signing secret, which `test/helpers.js` holds.

- `endpoint-ping.json`: the ping Hookfern sends when an endpoint is added (the same body in every payload version).
- `order-paid-v2.json`, `order-paid-v3.json`: the same sandbox payment for order TM-10482, resent from Dashboard →
  Events → Resend once with the endpoint on each payload version.

Re-record after a change on Hookfern's side, never edit a body by hand: the signature covers every byte.
