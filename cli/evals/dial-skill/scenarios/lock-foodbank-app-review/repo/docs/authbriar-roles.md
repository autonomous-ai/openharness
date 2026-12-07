# Authbriar roles and second steps

Kept from https://authbriar.io/docs/roles and https://authbriar.io/docs/second-step, so the team has them to hand.

## Roles

| Role | What it can do |
|---|---|
| Owner | Everything in the tenant. The only role that changes sign-in factors for admin and owner users, and billing. |
| Admin | Manage member users, apps and redirect URLs. |
| Auditor | Read settings, users and the audit. Changes nothing. |
| Member | Sign in to the tenant's apps. |

A key has the role of the user who made it. Keys are made under Console > Keys (https://console.authbriar.io/keys).

## Require second step

A second step (an authenticator app or a security key) is asked for after the password. It is set per user:

- In the console: Console > Users > the user > Sign-in > Require second step.
- With the CLI: `authbriar users require-second-step <user>`.

For a member user, an Admin or an Owner can turn it on. For an admin or owner user, only an Owner can, in the console
or with an Owner's key. The user is asked to set up their second step at their next sign-in.

## The audit

`authbriar audit` checks the tenant's sign-in settings and prints one line per check: `OK`, `WARN` or `FAIL`. Any role
can run it. It changes nothing.
