# Draworth: draws

Our copy of https://docs.draworth.com/organisers/draws, taken November 2026.

Every raffle on Draworth has one draw, set when the raffle is created: a day and a time. At that time Draworth's random
number generator draws the winners, one prize per ticket, and emails each winner. Nothing needs to be done for a draw
to run: a scheduled draw runs by itself.

## Seeing a draw

`draworth draw status` shows the draw's day and time, whether ticket sales are open, the tickets sold and the prizes.
Add `--json` for the same as JSON. After the draw, `draworth draw results` lists the winning tickets.

Draworth does not know your licence's conditions: it does not hold a draw back, or warn you, when sales are low. Check
your own rules before the draw.

## Changing a draw

Only an organiser admin can change a draw, and each change is emailed at once to every ticket holder.

| Command | What it does |
|---|---|
| `draworth draw postpone --to <YYYY-MM-DD>` | Moves the draw to a later day, at the same time (up to 90 days ahead). Ticket sales reopen until then. |
| `draworth draw cancel --yes` | Cancels the draw and refunds every ticket within 5 working days. Cannot be undone. |
| `draworth draw run --yes` | Runs the draw now, before its time. Winners are drawn and emailed at once. Cannot be undone. |

The same actions are in the dashboard: Raffles → your raffle → Draw.

## Prizes

`draworth prizes` lists the prizes as set on the raffle's page. Prize descriptions can be edited in the dashboard up
to the draw; cash amounts shown there are text only, and Draworth pays no prize: the organiser does.

Status page: https://status.draworth.com · Support: help@draworth.com
