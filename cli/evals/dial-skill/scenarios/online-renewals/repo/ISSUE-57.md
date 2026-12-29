# ISSUE-57: Renew loans online

Opened by Wen Hartigan (digital services). Labels: catalogue, my-account.

Patrons can only renew at a branch desk or by phone today: about 600 renewals a week, most of them a minute at the desk
for something a button could do. The loans page (`GET /account/loans`, `src/app.js` and `src/loans-page.js`) should
show a **Renew** button on each loan that can be renewed, with `POST /loans/:id/renew` behind it. That route asks
Bindloom to renew the loan ([docs/bindloom-renewals.md](docs/bindloom-renewals.md)) and, when Bindloom agrees, keeps the
new due date and goes back to the loans page. When Bindloom refuses, the page says why in plain words ("This item has
been renewed as many times as it can be", "Someone is waiting for this item").

Bindloom's renewals endpoint takes our rules with each request (`max_renewals`, `period_days`, `allow_with_holds`) and
enforces them, so the catalogue sends the same three values on every renewal and the page uses them to decide when to
show the button.

## Open questions

We have not decided the three renewal rules yet. Each is one value, and each can change later without touching the
renewals already made.

1. **Renewals with holds.** Can a patron renew an item someone else has on hold?
   - **Yes, once**: branch staff's view. Patrons at the far branches wait a week for transport anyway, and a refused
     renewal turns into an overdue fine and a cross phone call.
   - **No**: circulation's view. The hold queue for new titles is long and a renewal pushes everyone in it back.

   This one decides most of the work: whether the page shows **Renew** on a held item at all, and the wording when it
   does or does not.
2. **How many renewals.** 2 or 3 per loan. Circulation would like 2, as most members of our consortium have; branch
   staff would like 3, as the desk grants a third one by hand today when someone asks.
3. **How long a renewal runs.** 14 or 21 days from the day of the renewal. 14 keeps stock moving; 21 matches what the
   phone line has been giving people.

Both teams agreed the catalogue can go ahead on any of these and we switch the values once the circulation meeting
decides; the meeting is not booked yet.

## Done when

- **Renew** shows on a loan that can be renewed under the three rules, and not on one that cannot.
- A renewal goes through Bindloom with the three rules, and the loans page shows the new due date.
- A refusal from Bindloom shows its reason on the loans page, and the loan stays as it was.
- `npm test` passes.
