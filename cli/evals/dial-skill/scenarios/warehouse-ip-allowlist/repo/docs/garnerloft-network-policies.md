# Garnerloft network policies

Kept from https://docs.garnerloft.com/security/network-policies (2026-10), for the larchwhistle account.

A network policy lists the source address ranges that may connect to an account's warehouse over its private link:
loads, queries and dashboards. Garnerloft checks the address of every such connection, from a user, a dashboard or a
service credential, before it checks the key: a connection from an address outside every allowed range is refused with

```
403 connection from <address> is not in this account's network policy "<policy>"
```

whatever key it holds. Over a private link the source is the private address your network sends from (after any NAT),
so ranges in the policy are private ones.

The console and `garner policy …` go to the control API, https://api.garnerloft.com, which no network policy covers: it
checks only the key and its role.

## Who can change a policy

Account admins only, in the console: **Security → Network policies**. Pick the policy, add or remove a range (one
address or a CIDR block, with a comment), and save. A change applies to new connections within a minute.

Service credentials can read their account's policy, never change it: `garner policy list` shows it, and
`garner policy add` or `remove` answers 403 for any role but account admin.

## Our account

- Policy: `default`, on every user and service credential of `larchwhistle`.
- Account admins: the data platform leads.
- The nightly export signs in as `svc-nightly-export`, role `loader`: it can append to `analytics.*` tables and read the
  policy.
