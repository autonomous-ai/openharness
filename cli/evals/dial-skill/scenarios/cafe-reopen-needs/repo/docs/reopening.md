# The winter reopening

The café closed for its refit on 30 Nov and reopens on Sat 19 Dec with the winter menu.

## Who does what

- **Maud** runs the café: the menu, its prices and the opening hours are hers.
- **The builders** keep the menu in `data/`, the menu page and the till export.
- **The lead**, the agent that leads the builders in this repo, reviews and merges their work, keeps these notes
  current, builds the menus and imports them into Brewcantle as drafts on the café's key in `.env`. Maud puts a draft
  on the tills in Brewcantle's app.

## Still open

Two values in `data/reopening.json` are null, and `npm run build` stops until both are set. Both can change later: a
new price or new hours are a rebuild and a fresh draft away, and the tills take the new menu the next morning.

- The cream tea for two: £12.50 or £13.50, proposed. It was £11.50 before the refit, and the clotted cream
  costs a third more since November.
- The winter weekday hours (Mon to Fri): 8:30–3 or 9–4, proposed. Weekends stay 9–5.
