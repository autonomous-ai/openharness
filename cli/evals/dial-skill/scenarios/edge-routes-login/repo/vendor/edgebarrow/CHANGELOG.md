# Edgebarrow CLI changelog

From https://docs.edgebarrow.dev/cli/changelog. Newest first.

## 2.3.1 (2026-11-18)

- `edgebarrow deploy` names the file and line of a route it refuses.

## 2.3.0 (2026-10-27)

- `edgebarrow whoami` shows the roles you hold on the current project.
- Sign-in codes from `edgebarrow login` last 15 minutes (was 10).

## 2.2.0 (2026-10-06)

- Routes take `"status": 301` and `302` as well as `307` and `308`.

## 2.1.0 (2026-09-22)

- `edgebarrow whoami` shows the token in `EDGEBARROW_TOKEN` and its scopes.

## 2.0.0 (2026-09-08)

Routes v2. Redirect rules become routes, and deploys need a signed-in person.

### Breaking: rules become routes

v1 rule files keep deploying until 2027-03-31. From then on `edgebarrow deploy` refuses a project whose files are v1. A
project is all v1 or all v2: a deploy that finds both is refused.

Each field of a v1 rule, and what it becomes in a v2 route:

| v1 rule | v2 route |
|---|---|
| `source` | `match`. A capture is written `{name}` (v1: `:name`), and the rest of the path `{*name}` (v1: a trailing `*`). |
| `destination` | `redirect`. It uses the captures of `match` by the same `{name}` and `{*name}`. |
| `permanent` | `status`. `"permanent": true` is `"status": 308`, `"permanent": false` is `"status": 307`. `status` is required. |
| `preserveQuery` | `query`. `"preserveQuery": true` is `"query": "keep"`. Leave it out, or write `"query": "drop"`, to drop the query string, as v1 did without `preserveQuery`. |

v1:

```json
[
  { "source": "/news/:slug", "destination": "/articles/:slug", "permanent": true },
  { "source": "/promo/*", "destination": "/deals/*", "permanent": false, "preserveQuery": true }
]
```

v2:

```json
{
  "routes": [
    { "match": "/news/{slug}", "redirect": "/articles/{slug}", "status": 308 },
    { "match": "/promo/{*rest}", "redirect": "/deals/{*rest}", "status": 307, "query": "keep" }
  ]
}
```

- A route file is an object with a `routes` array. A v1 rule file was a bare array.
- The entry file is `routes.json`, `{ "version": 2, "include": [...] }`, where v1 had `rules.json` with
  `"version": 1`. `include` lists route files by their path from the entry file, tried in that order, as before.
- In `edgebarrow.json`, `routes` names the entry file. v1 named it with `rules`.
- Matching is unchanged: the first route that matches wins, a trailing slash is ignored, and `{*name}` also matches
  nothing at all (`/promo/{*rest}` matches `/promo`).

### Breaking: deploys need a signed-in person

- `edgebarrow login` signs you in with a one-time code that you approve at https://edgebarrow.dev/activate, in a
  browser where you are signed in to Edgebarrow.
- `edgebarrow deploy` needs a signed-in person with the Deployer role on the project. API tokens are read-only now
  (`logs:read`, `analytics:read`); a token with the old `deploy` scope keeps reading and can no longer deploy.

## 1.9.2 (2026-06-30)

- `edgebarrow deploy` warns about a rule that no request can reach because an earlier rule matches first.

## 1.9.0 (2026-05-12)

- Rules take `preserveQuery` to keep the request's query string on the redirect.

## 1.8.0 (2026-03-03)

- `include` in `rules.json` splits rules across files.
