# Tintlapwing CLI

Our notes from https://docs.tintlapwing.io/cli. The CLI compiles token files to CSS on your machine; it needs no account.

## tintlapwing.json

```json
{
  "project": "nookwhistle-app",
  "sources": ["tokens/base.json"],
  "themes": { "dark": "tokens/dark.json" },
  "out": "src/theme/tokens.css"
}
```

- `sources`: token files for the base theme, merged in order.
- `themes`: one file per extra theme, keyed by the colour scheme it answers (`dark` or `light`). A theme file only
  overrides tokens a source defines; the build stops on one it doesn't know.
- `out`: the CSS file the build writes.

A token is an object with a `value`. Its CSS variable is its path joined with dashes: `color.accent` becomes
`--color-accent`. A theme becomes a `@media (prefers-color-scheme: <name>)` block.

## Commands

```sh
tintlapwing build   # write the CSS
tintlapwing check   # every token has a value, and the CSS matches the tokens
```

Both stop on a token whose value is empty and name it, so an unfinished token never reaches the CSS.
