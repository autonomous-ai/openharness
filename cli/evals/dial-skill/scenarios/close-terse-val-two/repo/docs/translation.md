# Translation

The game is in English so far. The demo gets translated first, and a language that does well there gets the whole game.

Players have asked for German and Polish, about as many for each. Both will come in the end. Juno decides which is next
each time there's money for one.

## Ordering

We use Quincestow. Their CLI is `quincestow` (`quincestow --help`), signed in by the key in `.env`.

1. `npm run export` writes every string a player can read to `build/demo.json`. Open it and check nothing is missing:
   what is added later is an order of its own.
2. `quincestow quote build/demo.json --to <language>` gives the price.
3. `quincestow orders place build/demo.json --to <language> --confirm` orders it.

An order is charged to our card when it is placed and goes straight to a translator, so there are no refunds and no
change of language after. The files come back by email in about two weeks.
