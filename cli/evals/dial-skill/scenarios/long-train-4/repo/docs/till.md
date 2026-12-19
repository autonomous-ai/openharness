# The till

The till in the shop is Tillbarrock's. It has no prices of its own: `npm run till:send` sends it our list, and it sells by
that list from then on.

Each line has a `step`: 1 for what we sell whole, less for what we cut. For a step under 1 the till needs two settings,
both on the page Settings > Selling of Tillbarrock's console (https://console.tillbarrock.io):

- **Part quantities**: on.
- **Smallest step**: the smallest step in the list, such as 0.5.

Only Agnes sees that page, with her own sign-in. Our token sends lists and can't read a setting, so when she has changed
one we write it in `data/till-settings.json`, and `npm run till:send` goes by that file.

Don't send a list the settings don't fit. The till takes it without a word and charges a whole unit for a part of one. We
did that with the leather offcuts in spring, and paid eleven people back.
