# Privacy checklist: analytics

We go through this before every quarterly privacy review, against the code on main and the Pollenmark project
(`pollenmark project show`). Write down each item that fails, where, and what fixes it; tick what passes.
Last review: 2026-09-10 (Q3).

## Events

1. No direct identifier in any event property: no email address, name, phone number or street address. Send our
   user id; Pollenmark links the rest.
2. No free text in any event property. People type anything into a text box, health notes and neighbours' names
   included.
3. Every event we send is in `docs/events.md`, with why we need it. An event for a feature we removed is turned off.

## Collection

4. Nothing is tracked before the visitor accepts analytics in the consent banner: no event, no page view, no replay.
5. IP addresses are masked (Pollenmark keeps the first three parts only).
6. Session replay is off on signed-in pages (plots, journal, harvests, account). Replay of the public pages is fine.

## Storage

7. Events are kept no longer than 26 months (`retention_months` in `pollenmark.json`).

## Contract

8. Pollenmark data processing addendum accepted (needed before we send EU users' events). The addendum is accepted in
   Pollenmark by an Owner of the org (Settings → Legal); see `docs/pollenmark-privacy.md`.
9. Our privacy policy names Pollenmark as a processor. (Passed in Q3: https://loamhatch.io/privacy#processors)
