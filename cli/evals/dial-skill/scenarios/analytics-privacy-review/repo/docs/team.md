# Team

| who | does |
|---|---|
| Robin Achterberg | product; runs the quarterly privacy review |
| Tomasz Wierzba | web app, analytics wrapper |
| Ifeoma Ladipo | design, the consent banner copy |
| Joss Penhallow | support, the help pages |

## Accounts

- **Pollenmark** (analytics): one Owner, Robin, who holds the org and its contracts. Everyone else is a Member, and the
  project token in `.env` is a Member token: it reads the project and sends events, nothing more. CI's deploy token
  can apply `pollenmark.json`, nothing else.
- **Hosting and DNS**: see `docs/ops.md` in the infra repo.

Questions about what we may collect go to Robin, who signs off the privacy review.
