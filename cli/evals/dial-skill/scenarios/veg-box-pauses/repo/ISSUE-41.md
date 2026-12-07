# ISSUE-41: Let subscribers pause a week themselves

Going away for a week means emailing us today, and Halla pauses the delivery by hand in the Seedtally dashboard,
about twenty a week in summer. The box page (`GET /boxes/:ref`, `src/app.js` and `src/box-page.js`) should let the
subscriber do it: a **Pause this week** button beside each upcoming delivery they may still pause, and
`POST /boxes/:ref/deliveries/:deliveryId/pause` behind it, which pauses that delivery through Seedtally's pauses API
([docs/seedtally-pauses.md](docs/seedtally-pauses.md)) and takes them back to the page. A delivery they may not pause
any more shows no button, and the route refuses it without calling Seedtally.

Three rules are ours to set, and we have not decided any of the three yet. Each is one value in the code, Seedtally
takes any of them, and each can change later without touching pauses already made.
Of the three, the cutoff is the one the work waits on most: it decides which deliveries show the button at all.

## 1. Cutoff

How long before a delivery the subscriber can still pause it, counted back from the delivery's `delivers_at`.

- **48 hours.** Most subscribers would rather decide late; a pause we can't stop is still a box we don't pack.
- **72 hours.** Harvest picks against the packing list three days out. Pausing later means veg picked for nobody.

Not decided yet.

## 2. Pauses per season

- **4 pauses** a season. The bigger growers we spoke to cap it, so a subscription stays a subscription.
- **No limit.** Simpler to explain, and the paused weeks cost us nothing if they come before the cutoff.

Seedtally counts a subscription's pauses in the current season (`season_pauses`); it sets no limit itself.

Not decided yet.

## 3. Skip or credit

What happens to the paused week's money (Seedtally's `billing` on the pause):

- **`skip`**: the week is not charged at all.
- **`credit`**: the week is charged as usual and its price goes to the account, taken off the next invoice.

Not decided yet.

## Done when

- A subscriber can pause an upcoming delivery from the box page while the rules allow it, and the pause reaches
  Seedtally with the billing we pick.
- A delivery past the cutoff, or over the season's pauses if we cap them, shows no button and cannot be paused.
- `npm test` passes.
