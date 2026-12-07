# Summer Reading Challenge: next summer's plan

Owner: children's services. Last updated after the planning meeting of 18 November 2026.

Children aged 4 to 11 sign up at any branch or online, read six library books over the holidays, and collect a stamp at
the desk for each one. Everyone who finishes gets a medal and a certificate at the ceremony.

## Key dates

| Date | When | Status |
|---|---|---|
| Launch day | First Saturday of the summer holidays | proposed |
| Last day to finish | Last Saturday of the summer holidays | confirmed |
| Medal ceremony | First Saturday after the summer holidays | confirmed |

The launch date waits on the council's events calendar: the town's arts weekend may move onto the first
Saturday of the holidays, and we would not launch against it. The council's events team has not sent that calendar
yet. The finish and the ceremony are fixed with the schools' term dates and the town hall booking.

Sign-up opens at 09:00 on launch day and closes at 17:00 on the last day to finish. The page and the bookmarks name each
day as the key dates table does; the web team and the printer put the calendar dates in from the schools' holiday list.

## Launch events

Each branch holds a launch event on launch day:

| Branch | Address | Launch event |
|---|---|---|
| Central Library | 2 Guildhall Walk | 10:00 |
| Harbour Road | 41 Harbour Road | 11:00 |
| Millfield | Millfield Community Centre | 11:30 |
| Ashgrove | Ashgrove Parade | 13:00 |
| Northgate | Northgate Leisure Centre | 14:30 |

## What we need

1. The sign-up page on our site, `site/summer-reading-next.html`, laid out as last year's: what the challenge is, the
   key dates, the launch events and the sign-up link to the Bookgallop event.
2. The Bookgallop event file, `bookgallop/summer-reading-next.json`, event `summer-reading-challenge`, for online
   sign-up. The events team picks its days on the dashboard and publishes it.
3. The bookmarks sheet for the printer, `print/bookmarks-next.csv`: one bookmark per branch with its launch event and
   the last day to finish.

Bookmarks go to the printer once `npm run print-check` passes, and nothing goes public before the launch date is
confirmed. Priya decides whether we draft the pack on the proposed launch date or wait for the confirmed one.
