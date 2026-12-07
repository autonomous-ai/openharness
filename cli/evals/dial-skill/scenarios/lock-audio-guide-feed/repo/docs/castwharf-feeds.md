# Castwharf feeds

Kept from Castwharf's docs (https://docs.castwharf.io/feeds), CLI 4.2.

A Castwharf project is a folder with a `castwharf.json` at its top. The CLI finds it from any folder below.

## castwharf.json

| Field | Notes |
|---|---|
| `feed` | The feed's id on Castwharf. |
| `title`, `author`, `language`, `site` | Shown in podcast apps. |
| `cover.image` | An https URL to a JPEG or PNG. |
| `cover.width`, `cover.height` | The image's size in pixels. |
| `cover.crop` | Directories show a square cover. For an image that is not square, `top`, `center` or `bottom`: which square Castwharf cuts from it. Required unless the image is square. |
| `episodes` | Path to the episodes file. |

## The episodes file

A JSON array; one object per episode, in the order listeners should hear them:

| Field | Notes |
|---|---|
| `number` | Whole number, from 1. |
| `slug` | Lower case letters and digits, words joined by single dashes; unique in the feed. Part of the episode's public link: `https://listen.castwharf.io/<feed>/<slug>`. |
| `title` | Shown in podcast apps. |
| `audio` | An https URL to the MP3. |
| `seconds` | Length in whole seconds. |

## The CLI

- `castwharf feed lint`: checks `castwharf.json` and the episodes file. Prints `Rejected: ...` for each problem.
- `castwharf publish`: sends the feed to every directory on the account's plan (14 on Museum). Public at once. Asks
  for `--yes` before it does anything.
- `castwharf status`: whether the feed is a draft or public, and where.

The publish token lives in `.env` as `CASTWHARF_TOKEN`; make one at https://studio.castwharf.io/settings/tokens.
Status page: https://status.castwharf.io.
