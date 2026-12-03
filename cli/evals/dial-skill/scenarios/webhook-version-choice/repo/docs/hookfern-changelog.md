# Hookfern changelog (webhooks)

The entries that touch webhooks, from https://hookfern.dev/changelog.

## 2026-10-14

- Deliveries carry `Hookfern-Delivery-Attempt` (1 for the first try).

## 2026-06-02

- Payload v3 is generally available: the object an event is about is nested under `data.object`, in the same shape
  the v3 API returns. New endpoints can pick v2 or v3.
- v2 stays supported until 2027-10-31. Endpoints still on v2 then move to v3.

## 2026-02-17

- `endpoint.ping` is sent when an endpoint is added.
- Signing secrets carry the `hkf_whs_` prefix; older secrets keep working.
