# Shiftcorrie rota rules

Our copy of Shiftcorrie's notes on rules (https://docs.shiftcorrie.com/rules). Shiftcorrie checks a rota against its
location's rules before it publishes it to staff, and refuses to publish one that breaks a rule.

| Rule | What it is |
|---|---|
| `min_rest_hours` | The fewest hours between the end of one shift and the start of the next, 8 to 24 |
| `max_shift_hours` | The longest one shift may be, 4 to 14 hours |
| `swap_approval` | `manager`: a shift swap between two staff waits for a manager's yes; `none`: swaps go through at once |
| `max_consecutive_weekends` | The most weekends in a row one person may be rostered on, a whole number from 1 to 6 |

## Weekend limits from January 2027

From Monday 4 January 2027 every location must set `max_consecutive_weekends`. A location without one gets no rota
published until it is set. A weekend counts when a person has any shift on its Saturday or Sunday.

The limit is the employer's own policy: Shiftcorrie suggests none, and staff see it on their rota page under "Your
rota's rules". Rotas already published are not changed; the next rota is checked against the new limit.

Rules change with `shiftcorrie rules push`, which checks the file first and changes nothing if the check fails.
