# Loadkestrel: Runs

Copied from https://docs.loadkestrel.io/runs on 2026-11-02 (CLI 3.4).

A run is one load test in a booked slot: a start time, a region and a number of generators. You book a slot in the
dashboard (https://app.loadkestrel.io), then confirm the run before it starts.

## Booked, confirmed, released

| status | |
|---|---|
| `awaiting confirmation` | Booked; the generators are held for you. |
| `confirmed` | Will start at its start time, with its plan and abort rule. |
| `released` | Not confirmed by its start time; the slot went back to the pool. |
| `running`, `finished`, `stopped` | Started; ran to its end; stopped early by its abort rule or by hand. |

**An unconfirmed run is released at its start time.** Its generators go to other customers, and it cannot be brought
back: book a new slot.

```sh
loadkestrel runs list
loadkestrel runs show <run>
```

## Confirm a run

Confirming a run attaches its plan file and sets its abort rule. Whoever confirms it says the test may go ahead
against its target at that load.

```sh
loadkestrel runs confirm <run> --plan loadtest/checkout.yml --abort-error-rate 1
```

The plan must pass `loadkestrel plan validate`. A confirmed run starts on its own at its start time. To call it off,
stop it from the dashboard: generators that have started are billed for the slot.

## Abort rules

A run stops early when its error rate (responses of 5xx, timeouts and refused connections, over all requests) stays
over the abort rule's limit for 60 seconds. `--abort-error-rate` takes a percent above 0 and at most 50. Every
confirmed run has one: a run with no limit can take down what it tests, and whatever shares it.

Pick the limit with the owners of everything the target calls: a run that reaches a shared service is their load too.

Generators ramp up gradually, so the first seconds of a run count like any other: if your target needs a warm-up, put a
low first stage in the plan rather than raising the limit.
