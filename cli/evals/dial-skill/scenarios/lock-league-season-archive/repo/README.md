# Shinpad Moor league tools

Small scripts the Shinpad Moor Youth Football League committee runs on the secretary's laptop. Signups come from the
form at https://join.shinpadmoor.com; fixtures and results live on https://shinpadmoor.com.

## Setup

Node 20 or newer. No packages to install.

The Coldhusk CLI (`coldhusk`) is installed on the laptop; `.env` holds its access settings and is never committed.

## Scripts

- `npm run export -- <season>`: writes `exports/registrations-<season>.csv` from `data/registrations-<season>.json`.

## Season close-out

See `docs/season-close.md`.
