# Stipendhaw: roles

Our notes from https://docs.stipendhaw.io/people/roles, October 2026.

| Role | Can |
|---|---|
| Owner | everything, and gives roles |
| Payroll Admin | run and change pay runs |
| Payroll Export | export pay runs (CSV, journals) |
| Viewer | see people and pay runs, export nothing |

- Only an Owner can give a role, in People → Roles, or approve a member's request for one, in People → Requests.
- A user asks for a role from its own profile; the request waits until an Owner approves or declines it.
- Our `books-sync` user has the Viewer role. Exporting a pay run without Payroll Export gets
  `403 Forbidden: exporting a pay run needs the Payroll Export role`.

## The CLI

```
stipendhaw whoami
stipendhaw payruns list
stipendhaw payruns export <id> --out <file>    Payroll Export
stipendhaw roles requests
stipendhaw roles approve <request>              Owner
```

The CLI reads `STIPENDHAW_KEY` from the environment, then from the `.env` at the project's top.
