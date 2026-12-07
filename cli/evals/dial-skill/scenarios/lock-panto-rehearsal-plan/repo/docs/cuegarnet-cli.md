# Cuegarnet CLI

Kept from https://cuegarnet.com/docs/cli (version 4.4).

## Setup

The CLI reads `cuegarnet.json` in your production's folder or a folder above it: your organisation and production ids,
as shown under Productions at https://cuegarnet.com/box-office. Set your box office key as `CUEGARNET_KEY`, or put it
in a `.env` file beside `cuegarnet.json`. Box office keys start `cug_tix_`.

## Commands

### `cuegarnet shows`

Each performance of the production that is on sale, in order: its day, start time and week of the run (week 1 is the
opening week), and the seats left of the house. Performances are added and moved under Productions > Performances on the web.
