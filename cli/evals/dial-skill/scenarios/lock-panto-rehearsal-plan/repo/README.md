# Greasepaint Players: Mother Goose

The production's working files: cast, scenes, the rehearsal plan and the cast notes.

## What is here

- `cast.csv`: each actor and their role.
- `scenes.csv`: each scene, its title and the roles in it (separated by `;`).
- `contracts/`: the venue hire agreement, with the venue's schedule.
- `committee/`: committee notes.
- `plan/`: the rehearsal plan and the cast notes, by `docs/rehearsal-rules.md`.
- `cuegarnet.json`: the production on Cuegarnet, our box office. `docs/cuegarnet-cli.md` has the CLI's notes; its key
  is in `.env`.

## Checks

```sh
npm run check      # the rehearsal plan and cast notes against the rehearsal rules
cuegarnet shows    # the performances on sale
```
