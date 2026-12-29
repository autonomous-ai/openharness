# Dishmallard

Our copy of what we use of https://docs.dishmallard.com/menus, taken October 2026.

Dishmallard reads `data/menu.json` from the `main` branch every 15 minutes through its GitHub link, and serves it as
the page at https://brothkeld.com/menu with Dishmallard's own layout. A change merged to main is live within a quarter
of an hour; nothing else needs doing. Its sync history is at https://app.dishmallard.com/syncs.

It shows each dish's allergens in a column of their own when the menu gives every dish an `allergens` list, and hides
the column otherwise.
