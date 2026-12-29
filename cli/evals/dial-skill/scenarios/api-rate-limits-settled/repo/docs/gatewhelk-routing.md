# Gatewhelk: Routes and forwarded headers

Copied from https://docs.gatewhelk.dev/routing on 2026-03-02.

A service's routes say which paths Gatewhelk forwards to its upstream. Push them through the admin API,
`PUT https://admin.gatewhelk.dev/v1/services/{service}/routes` with the routes file as the body, signed with an admin
key (`gwk_adm_` and 24 characters, made at https://console.gatewhelk.dev/settings/admin-keys).

## Headers Gatewhelk adds

Gatewhelk forwards the request as it came, with these added:

| header | value |
|---|---|
| `Gatewhelk-Request-Id` | A unique id for the request, also in Gatewhelk's request log. |
| `Gatewhelk-Client-IP` | With the `client-ip` plugin: the address the request came from, as Gatewhelk's edge saw it. Any `Gatewhelk-Client-IP` a client sends is dropped first. |
| `X-Forwarded-For` | The client's own `X-Forwarded-For`, if any, with the edge's address appended. Clients can write anything in it: use `Gatewhelk-Client-IP` for the caller's address. |
| `X-Forwarded-Proto` | `https` |

## Retries

With `retries` set on the upstream, Gatewhelk retries a request that could not connect, at most that many times, and
never one the upstream answered.
