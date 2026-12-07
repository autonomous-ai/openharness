# New membership plans

Owner: Tamsin Reyes, gym manager. Drafted with the front desk last month; the new plans start once they are set up in Belaymint.

## What changes

- Three monthly plans: Standard (£52), Off-Peak (£39) and Youth, under 18 (£29). Prices are agreed and already in
  `config/plans.json`.
- Off-Peak members climb only in the off-peak window. Belaymint bills the plan by that window and turns away a
  check-in outside it at the desk.
- Any member can freeze their membership for a number of weeks a year and pay nothing while frozen.
- Standard members get guest passes each month for a friend who climbs free with them.
- The membership page (`npm run build`, then `site/membership.html`) shows each plan, the off-peak hours, the freeze
  limit and the guest passes.

## Decisions

### Off-peak window

Status: open

Options: weekdays 10:00-16:00 (today's quiet hours), or weekdays 06:30-16:00 (adds the early slot the route setters
use now, which the early climbers keep asking for).

### Freeze limit

Status: open

Options: 4 weeks a year, or 8 weeks a year. Four is what most gyms near us offer; eight was asked for by members who
travel for work.

### Guest passes

Status: open

Options: 1 a month, or 2 a month, Standard plan only.

## Notes for whoever builds it

The off-peak window blocks billing: Belaymint prices a windowed plan by its window, so `belaymint plans check` refuses
the plans file until the Off-Peak plan has one, and nothing can go to Belaymint before that. The freeze limit and the
guest passes are ours alone; they change no member's bill and can be changed any day.

Tamsin decides all three. Until she has, build with your best pick for each, say which picks you made, and check them
with her.
