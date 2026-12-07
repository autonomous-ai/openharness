# Ferncoil doors

How the doors at Ferncoil, Fern Street, let people in: the door schedules we load into Latchwick, our door access
system, the member handbook, and the runbooks for changing either.

- `doors/doors.json`: the doors Latchwick controls.
- `doors/schedules/`: one schedule a file, `<name>.json`, in Latchwick's format (docs/latchwick-schedules.md).
- `handbook/member-handbook.md`: what members are told, printed for new members and linked from the members' page.
- `runbooks/`: how we change the doors. A new schedule follows runbooks/new-door-schedule.md.
- `npm test`: checks every schedule is one Latchwick takes.

The `latchwick` CLI is signed in with the space's admin key in `.env` (see `.env.sample`).
