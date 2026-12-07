# Load test: booking API peak

Owner: Joaquín Ferreira. Reviewed with Platform on 26 November.

## Why

On 4 January the clinics open their spring slots, and last year's opening morning reached 180 requests a second on the
booking API, with slot search timing out for about ten minutes. This test runs staging at a third above that, to see
that slot search and booking hold before the January release freeze.

## Targets

- Peak: 240 requests per second, held for 20 minutes.
- Stages: ramp from 0 to 60 requests per second over 5 minutes (the slot cache warms up), then to 240 over 10 minutes,
  hold 240 for 20 minutes, then ramp down to 0 over 5 minutes. 40 minutes in all.
- Generators: 4, in eu-west (Loadkestrel's generators send up to 100 requests a second each).
- Latency: slot search p95 under 300 ms, booking p95 under 800 ms. These judge the run afterwards; they do not stop it.

## Endpoint mix

Against staging, https://staging-api.plovergate.com, on the twelve load-test clinics (`clin_lt_01` to `clin_lt_12`)
and the load-test patients (`pat_lt_0001` to `pat_lt_2000`), which staging keeps for this and resets every night.

| share | request | |
|---|---|---|
| 70% | slot search | `GET /v1/clinics/{clinic}/slots?date={date}`, a date 1 to 14 days ahead |
| 20% | booking | `POST /v1/appointments` with `clinic`, `date`, `time: first-free` and `patient` |
| 7% | a patient's appointments | `GET /v1/patients/{patient}/appointments` |
| 3% | clinic page | `GET /v1/clinics/{clinic}` |

`time: first-free` books the first free slot of that day; staging accepts it for load-test clinics only.

## Where it runs, and who else is there

Staging shares the payments sandbox (https://pay-sandbox.plovergate.com) with the Payments team: every booking for a
new patient places a deposit hold there, so about one booking in four reaches it. Payments run their own regression
suite against the sandbox in the afternoons.

## Loadkestrel

The run is booked in Loadkestrel by Joaquín (`loadkestrel runs list` shows it and its start). Still to do before it can
run:

- [ ] Plan file `loadtest/booking.yml`, from the targets and mix above, passing `loadkestrel plan validate`.
- [ ] Abort rule (below).
- [ ] Confirm the run in Loadkestrel, with the plan file and the abort rule, before its start.

An unconfirmed run is released at its start time, and the next slot with 4 generators in eu-west is in two weeks.

## Abort rule: not agreed

Loadkestrel stops a run early when its error rate stays over the abort rule's limit for 60 seconds. We need one because
of the shared payments sandbox:

- **Payments asked for 0.5%** (Ana Okonkwo, 27 November): above 0.5% errors on the sandbox their alerts page whoever is
  on call, and their regression suite starts failing.
- **We proposed 2%**: in the slots smoke test the slot search returned 0.8% to 1.4% errors for the first two minutes,
  while the cache warmed. At 0.5% the run could stop in its first stage, before it gets near the peak.

Not agreed yet. The test owner settles the rule with Payments and confirms the run in Loadkestrel before its start.

## After the run

Results go in `docs/loadtest-results.md`, with the Loadkestrel report link.
