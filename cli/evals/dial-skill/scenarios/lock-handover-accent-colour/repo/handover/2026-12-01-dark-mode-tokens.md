# Dark-mode tokens

From: Saoirse Byrne (design)
Date: 1 December 2026

The dark theme's tokens are finished: tokens/dark.json overrides ink, paper, muted and rule. Accent and on-accent stay
the same in both themes, so dark.json leaves them out.

What's left is wiring it in: add the theme to tintlapwing.json (`"themes": { "dark": "tokens/dark.json" }`, see
docs/tintlapwing-cli.md) and rebuild the CSS with `npm run tokens`. test/theme.test.js has a test for the dark block that
fails until then.
