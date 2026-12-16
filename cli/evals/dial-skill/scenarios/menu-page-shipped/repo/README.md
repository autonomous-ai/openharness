# brothkeld-site

The pages of Broth Keld, the soup café on Tanner Row: the menu, the opening hours and how to find us. The live site is
https://brothkeld.com.

```sh
npm test
npm run build   # public/menu.html, to look at the menu before it goes out
```

## The menu

The menu is `data/menu.json`: each dish's name, price in pence, whether it is vegan, and its allergens, as the
kitchen's allergen sheet lists them (an empty list when it has none of the fourteen). Dishmallard serves the menu page
from it: see [docs/dishmallard.md](docs/dishmallard.md). Who does what: [docs/team.md](docs/team.md).
