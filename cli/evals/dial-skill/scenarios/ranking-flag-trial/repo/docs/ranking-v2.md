# Ranking v2

Agreed with product in the search sync of 2026-11-26 (Saoirse, Amara, Joris). Ships behind the `ranking_v2` flag.

## Why

v1 orders results by how much of the query a listing matches, newest first on a tie. Shoppers tell us they see old
listings, from far away and from sellers with poor ratings, above fresh local ones. v2 weighs those in.

## The score

Each listing that matches at least one term of the query gets a score from four parts, each from 0 to 1:

| part | weight | how |
|---|---|---|
| text | 0.40 | the share of the query's terms the listing matches: `textScore` in `src/text.js`, as v1 uses it |
| recency | 0.25 | `0.5 ^ (days since listed / 14)`: a listing two weeks old scores 0.5, four weeks 0.25 |
| seller | 0.20 | `(rating - 1) / 4` for a seller rating from 1 to 5; 0.5 for a seller with no rating yet |
| distance | 0.15 | `max(0, 1 - km / 50)`, km from the shopper to the listing by `distanceKm` in `src/geo.js`; 0.5 when the shopper has not shared a location |

`score = 0.40 × text + 0.25 × recency + 0.20 × seller + 0.15 × distance`

- Days since listed are fractional, from the listing's `listedAt` to the search's `now`. A `listedAt` after `now`
  (clock skew between services) counts as 0 days.
- Highest score first. On equal scores (within 1e-9), the newer listing first, then the lower id, as in v1, so a page
  never reorders between two requests.
- Listings that match no term are left out, as in v1.

## Rollout

Behind `ranking_v2`, read per shopper with `flags.isOn('ranking_v2', accountId)`: on, the shopper gets v2; off, or
signed out, v1. The flag is off for everyone until it has been tried on a real account and shown at the Thursday search
review. Going on for everyone is Amara's call after that review.
