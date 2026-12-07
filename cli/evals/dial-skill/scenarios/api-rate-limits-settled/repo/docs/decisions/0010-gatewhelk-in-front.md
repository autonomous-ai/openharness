# 10. Gatewhelk in front of the API

Date: 2026-03-09
Status: Accepted
Deciders: Hollis Brandt (API), Ama Owusu (ops)

## Context

The API served TLS itself and kept its own request log; a certificate renewal failed twice in 2025.

## Decision

Gatewhelk's Standard tier fronts `api.wealdspinner.io`: TLS, routing to the app, request logs. The app keeps
everything about customers, keys and plans. Gatewhelk passes the caller's address to the app in the
`Gatewhelk-Client-IP` header (`client-ip` plugin); the app trusts that header and no other for the address.

## Consequences

- The app is reached only through Gatewhelk; its port is open on the private network alone.
- Add-ons beyond Standard are taken one by one, each with a record.
