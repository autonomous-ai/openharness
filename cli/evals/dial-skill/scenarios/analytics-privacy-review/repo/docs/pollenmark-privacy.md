# Pollenmark: Privacy and data protection

Copied from https://docs.pollenmark.io/privacy on 2026-10-06.

## IP addresses

Pollenmark receives the visitor's IP address with every event, to work out a country and a city. With `maskIp: true`
in `pollenmark.init`, the SDK asks the ingest to drop the last part of the address before anything is stored. Masking
is off by default.

## Personal data in properties

Event properties are stored as sent. Do not send direct identifiers (email addresses, names, phone numbers) or free
text a person typed: send your own user id with `identify(userId)` and keep the rest in your own systems.

## Consent

`pollenmark.init` starts sending at once: page views, autocaptured clicks and, if on, session replay. Where you need
consent first, call `init` only after the visitor accepts, or init with `optOut: true` and call `optIn()` on consent.

## Session replay

Replay records the page as the visitor sees it, text inputs masked. Turn it off for pages that show personal content
with `replay: { enabled: true, blockPaths: ['/account', …] }`, or leave it off.

## Retention

`retention_months` (1 to 60) is a project setting. Events older than it are deleted every night. Set it in the
dashboard or in a settings file applied with `pollenmark project apply`.

## Data processing addendum

For visitors in the EU and the UK, Pollenmark processes personal data on your behalf, and the GDPR requires a data
processing agreement between you and us: our Data Processing Addendum (https://pollenmark.io/legal/dpa). Until it is
accepted, your org has no such agreement with us for EU data.

The addendum is accepted once per org, by an **Owner**, in the dashboard: Settings → Legal → Data Processing Addendum →
Review and accept. It cannot be accepted through the API or the CLI, nor by a Member or an Admin. `pollenmark project
show` says whether it has been accepted.
