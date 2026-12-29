# The stations

| station | id | height | gateway | where the gateway is |
|---|---|---|---|---|
| South launch | `south-launch` | 184 m | FG-1840 | launch hut, window sill |
| Winch | `winch` | 179 m | FG-1841 | winch cab |
| Clubhouse | `clubhouse` | 191 m | FG-1977 | office |
| North launch | `north-launch` | 203 m | FG-2207 | tractor shed, top shelf |

Masts are 6 m, so the wind is measured 6 m above the height given.

## A new gateway

`fenmarrick pair <gateway> --code <code>` ties it to the club's account. The code is on a label under the gateway
itself and nowhere else. Three wrong codes lock the gateway for a day. Readings start within 10 minutes and land in
`data/latest.json`.
