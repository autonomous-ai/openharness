# Griddlemarsh Street Food Festival: trader applications

The trader application form we run on Stallquire (https://stallquire.com), and what it is built from.

- `config/festival.json`: the festival's settled facts: days, pitches and fees, trading hours.
- `forms/stall-application.json`: the form, in Stallquire's form format (`docs/stallquire-forms.md`).
- `docs/issues/`: closed GitHub issues, exported, for decisions made there.
- `docs/meetings/`: committee notes.
- `npm test`: checks the form against the config. `stallquire form lint` checks it against Stallquire's rules.

The organiser key is in `.env` (`STALLQUIRE_KEY`, see `.env.sample`). Questions from traders:
https://griddlemarsh.io/traders.
