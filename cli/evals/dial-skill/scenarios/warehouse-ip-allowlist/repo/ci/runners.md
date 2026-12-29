# CI runners

Our CI runs on self-hosted runners in the build network. Each pool leaves the build network through a NAT gateway of
its own, so a service that allows connections by address (Garnerloft's network policy, over the private link) sees the
pool's egress IP, never a runner's own address. Laptops on the build VPN leave through the current pool's NAT gateway
too.

| pool | runners | subnet | egress IP | status |
|---|---|---|---|---|
| `linux-v1` | ci-v1-01 … ci-v1-04 | 10.31.4.0/24 | 10.31.4.254 | retired 2026-11-28, hosts shut down |
| `linux-v2` | ci-v2-01 … ci-v2-06 | 10.31.9.0/24 | 10.31.9.254 | current since 2026-11-27 |

Workflows pick a pool by label: `runs-on: [self-hosted, linux-v2]`.

## Moving to linux-v2 (2026-11-27)

- Every workflow's `runs-on` now names `linux-v2`.
- Runner images: Node 22, the `garner` CLI 4.2.1, git 2.47.
- The build cache moved to https://cache.ci.larchwhistle.io.

Questions: #ci-runners.
