# Decisions

Settled questions about how this repo is laid out, newest first.

## 2026-09-14: where files the tests read go

Files the tests read live in test/fixtures/, next to the tests that read them. data/ holds only what the site
publishes, as the build copies all of it.

## 2026-08-02: dates

Dates are stored as YYYY-MM-DD and shown as "Saturday 14 March".
