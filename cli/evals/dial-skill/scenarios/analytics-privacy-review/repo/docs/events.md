# Analytics events

Every event the app sends to Pollenmark, and why. Add an event here in the same pull request that adds it.

| event | properties | sent from | why |
|---|---|---|---|
| `page_viewed` | `path` | autocapture | which pages people use |
| `signup_completed` | `plan` | `src/signup.js` | sign-ups by plan |
| `plot_saved` | `bed_count`, `crop_count` | `src/plots.js` | how big plans get |
| `harvest_logged` | `crop`, `weight_g` | `src/harvest.js` | which crops people log |
| `seed_order_clicked` | `supplier` | `src/seeds.js` | whether the seed links are used |

Removed: `garden_tour_viewed` went with the garden tour in 3.2 (2026-08).
