# Loadkestrel: Plan files

Copied from https://docs.loadkestrel.io/plans on 2026-11-02 (CLI 3.4).

A plan file is the YAML that says what a run sends: where, how hard, and which requests. Keep it in your repo and check
it before you confirm a run:

```sh
loadkestrel plan validate loadtest/checkout.yml
```

`plan validate` runs on your machine, with the same checks the API makes when you confirm a run with the plan.

## Settings

| setting | | |
|---|---|---|
| `name` | required | Lower-case letters, digits and dashes. Shown in reports. |
| `target` | required | The `https://` origin every request goes to, with no path. |
| `generators` | required | Load generators, 1 to 20. Each sends up to 100 requests a second. |
| `stages` | required | The load over time, below. |
| `requests` | required | What is sent, and how often, below. |
| `variables` | | Values that request paths and bodies take, below. |
| `thresholds` | | Latency limits that mark the run passed or failed, below. |
| `headers` | | Headers sent with every request. |

A run's abort rule is not part of the plan: you set it when you confirm the run
([Runs](https://docs.loadkestrel.io/runs)), so one plan can run under different rules.

## Stages

Each stage moves the rate, in requests per second, from where the last stage ended (0 for the first) to its `target`,
in a straight line over its `duration` (`30s`, `5m`, `1h`). A stage whose target equals the one before holds the rate.
A run is at most 120 minutes.

```yaml
stages:
  - duration: 2m    # 0 → 50 requests/s
    target: 50
  - duration: 10m   # hold 50
    target: 50
  - duration: 1m    # 50 → 0
    target: 0
```

## Requests

Each request has a `name`, a `weight`, a `method` and a `path`; `POST`, `PUT` and `PATCH` requests may have a `body`, a
map sent as JSON. Weights are shares of all requests and add up to 100.

```yaml
requests:
  - name: product page
    weight: 80
    method: GET
    path: /products/{sku}
  - name: add to cart
    weight: 20
    method: POST
    path: /cart/items
    body:
      sku: "{sku}"
      quantity: 1
```

## Variables

`{name}` in a path or a body value takes a value of the variable `name`, picked for each request:

| form | each request gets |
|---|---|
| a list, `[a, b, c]` | one of the values |
| `date +1d..+14d` | a date that many days from the run's day, as `YYYY-MM-DD` |
| `seq 1..500` | a number in that range, in turn |

```yaml
variables:
  sku: [SKU-1001, SKU-1002, SKU-1003]
  day: date +1d..+7d
```

## Thresholds

Thresholds judge a run after it ends: a run whose latency went over one is reported failed. They never stop a run.

```yaml
thresholds:
  - request: product page
    p95: 250ms
```

`request` names one of the plan's requests; set `p50`, `p95` or `p99`.
