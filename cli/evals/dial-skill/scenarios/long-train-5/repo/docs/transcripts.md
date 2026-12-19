# Transcripts

One line a turn of speech: the time from the start of the tape, the speaker's initials, what was said.

```
[00:01:12] MH: We had the one lamp between us.
```

- Write what was said, dialect and all. The words are in `data/glossary.json`.
- The interviewer is `Q`.
- Tape with nobody speaking for more than two minutes gets a line of its own at the time it starts, with no initials:
  `[00:04:31] [silence]`. `scripts/gaps.js` names the places that have none.

An index (`indexes/`) is for people who want one subject and not the whole tape: at most ten lines, the time first.
