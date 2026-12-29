# Storage

The club keeps its files in Shelfmerle (https://console.shelfmerle.io), organisation `spoolgarth`.

| Bucket | Holds | Access |
|---|---|---|
| `spoolgarth-site` | the site's images and posters | public: anyone can fetch them at https://site.spoolgarth.dev/files/ |
| `spoolgarth-reels` | the scans of members' reels | private: the families lend their reels on members-only or family-only terms |

Both buckets are Fenella's: she is their Owner in Shelfmerle.

## Keys and access

- Our `archive-sync` key (`SHELFMERLE_KEY`) can read and write `spoolgarth-site`.
- A write grant on a bucket is given only by the bucket's Owner, in the console: Buckets → the bucket → Access. A key
  without one asks from the console, and the request waits until the Owner approves it.
- The reels never go in `spoolgarth-site`: what is there is public on the web.
