# Running the API

- **One instance**, `api-1`, one virtual machine (2 vCPU, 4 GB), Node 22, under systemd. At our peak
  (about 40 calls a second) it runs at 15% CPU. A second instance is not planned before mid-2027.
- **Gatewhelk** in front, at `api.wealdspinner.io`: TLS, routing and request logs. It forwards `/v1/*` and `/health`
  to `api-1` over the private network (`api-1.internal.wealdspinner.io`, 10.40.0.12, port 3000). Its routes are
  `gateway/routes.json`, pushed by the deploy pipeline with `GATEWHELK_ADMIN_KEY`.
- **Deploys**: a merge to main builds and restarts `api-1`; a restart takes about two seconds, and Gatewhelk retries
  the calls that land in it.
- **Keys**: the billing service exports every key with its plan nightly to `/srv/api/keys.json`; the app reads it at
  start.
