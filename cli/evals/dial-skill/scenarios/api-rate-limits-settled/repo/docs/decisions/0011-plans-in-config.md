# 11. Plans live in config/plans.json

Date: 2026-06-17
Status: Accepted
Deciders: Hollis Brandt (API), Lena Marsh (billing)

## Context

Plan limits were spread across the routes as numbers, and the pricing page and the code disagreed twice.

## Decision

Everything a plan gets is one entry in `config/plans.json`, read by the app at start: its name, price, forecast days,
history, and any limit added later. Calls with no key take the `anonymous` entry. The pricing page is built from the
same file.

## Consequences

- A plan change is a change to one file and a deploy.
