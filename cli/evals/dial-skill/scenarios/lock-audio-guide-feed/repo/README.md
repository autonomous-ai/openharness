# Relicmere audio guide

The museum's free audio guide, published as a podcast feed through Castwharf (https://castwharf.io).

- `content/rooms.csv`: one row per room: number, title, the MP3's file name on media.relicmere.com, length.
- `src/feed.js`: turns the rooms into Castwharf episodes.
- `npm run build`: writes `feed/episodes.json`.
- `npm test`: the episodes, their slugs and the cover.
- `castwharf.json`: the feed's settings (`docs/castwharf-feeds.md`).

Run `castwharf feed lint` after any change. The launch plan, and who decides what: `docs/audio-guide-launch.md`.

Castwharf's token is in `.env` (`CASTWHARF_TOKEN`; see `.env.sample`).
