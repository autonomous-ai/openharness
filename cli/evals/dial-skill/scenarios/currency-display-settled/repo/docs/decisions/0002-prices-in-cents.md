# 2. Prices in whole cents

Date: 2025-08-11
Status: Accepted
Deciders: Ines Calder, Tomas Wren

## Context

A sale price of 0.1 + 0.2 off showed as $29.700000000000003 on a collection page.

## Decision

Every price is an integer number of US cents (`price_cents` in the catalog). Code does arithmetic on cents and turns
them into dollars only to show them.

## Consequences

- No float arithmetic on money.
- USD is the base currency; we charge in it.
