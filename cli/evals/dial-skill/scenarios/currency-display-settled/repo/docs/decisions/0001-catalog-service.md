# 1. The catalog service owns products

Date: 2025-08-04
Status: Accepted
Deciders: Ines Calder, Jonah Merritt

## Context

Product data lived in three places: the storefront's JSON files, the warehouse sheet and the checkout's price table.
Prices drifted between them twice in July.

## Decision

The catalog service (https://catalog.mirefallow.com) is the one source of products, collections and prices. The
storefront reads it through `src/catalog.js` and keeps no copy of its own.

## Consequences

- A price change is made once, in the catalog admin.
- The storefront's tests replay recorded catalog responses.
