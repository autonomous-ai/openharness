# Quillmesh events

What the shop sends to Quillmesh, so the funnel and revenue boards in the console stay right. A new event, or a new
property on one, goes in this table in the same pull request.

| event | sent by | properties |
|---|---|---|
| identify | `accounts/signup.js`, `accounts/profile.js` | traits: `name`, `instrument`, `level` |
| alias | `accounts/login.js` | the visitor's anonymous id, joined to the account's |
| Account Created | `accounts/signup.js` | `userId`, `instrument` |
| Signed In | `accounts/login.js` | `userId`, `method` |
| Catalog Searched | `catalog/search.js` | `userId`, `query`, `results` |
| page: Score | `catalog/score-page.js` | `userId`, `scoreId`, `composer` |
| Item Added | `cart/add-item.js` | `userId`, `scoreId`, `priceCents` |
| Order Completed | `checkout/complete.js` | `userId`, `orderId`, `totalCents`, `items` |
| Order Refunded | `checkout/refund.js` | `userId`, `orderId`, `amountCents`, `reason` |
| Score Downloaded | `downloads/deliver.js` | `userId`, `orderId`, `scoreId` |
| Newsletter Joined | `newsletter/subscribe.js` | `userId`, `lists` |
| Daily Sales Digest | `jobs/nightly-digest.js` | `day`, `orders`, `revenueCents` |

No email address, name of a card holder or payment detail goes in a property: `userId` is enough to join an event to
an account inside our own systems.

## Where to look

- Console, project fern-quarto-shop: https://console.quillmesh.dev/projects/fern-quarto-shop
- Node SDK reference: https://docs.quillmesh.dev/sdk/node
- Ingest status: https://status.quillmesh.dev
- The sandbox project takes batches that never feed the production boards; `npm run smoke` sends there.

Events take up to two minutes to show in the console. A batch the ingest API refuses is logged by the nightly job
with its HTTP status; a 401 there means the write key was rotated in the console.
