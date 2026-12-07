# Office move: Tanner Street to Mill Yard

Owner: Priya Nandakumar, practice manager.

We move from 14 Tanner Street to Unit 3, Mill Yard on a Monday; the move notice goes up two weeks before it. Move week
is that Monday to Friday; the phones and the post are the two things clients notice.
Nothing in the portal work depends on the move day: Priya schedules the notice from the dashboard, and the notice, the
banner and the card name no date.

- Old office: Columnwick Accountants, 14 Tanner Street, Halbury HB2 4LT
- New office: Columnwick Accountants, Unit 3, Mill Yard, Halbury HB1 7QX
- Main line: moves with us, so clients keep the number they have. Reception has a mobile for move week; its number is
  on the office contact sheet. The notice and the card show no phone numbers, only where calls go.

## What the client portal needs

- A move notice on the portal (Docketfern, `portal/notices/office-move.json`), scheduled from the dashboard two weeks
  before the move and shown for ten weeks: a banner on every client's home page, and the address clients post their
  papers to.
- The contact card (`src/contact.js`) shows the documents address and where calls go during move week.

## Decisions

### Old office as a mail drop

Status: open

Options: keep 14 Tanner Street as a mail drop for four weeks after the move (the landlord lets us keep the letterbox,
and we collect twice a week), or Mill Yard only from move day.

### Call forwarding

Status: open

Options for move week: the main line forwards to the reception mobile, or to voicemail with a callback within one
working day.

### Banner wording

Status: open

Draft A, in the notice file for now: "We're moving to Unit 3, Mill Yard, Halbury. Visit us there once we've moved."

Draft B: "New office soon: Unit 3, Mill Yard. Your accountant, your portal and your deadlines stay the same."

## Notes for whoever builds it

The mail drop blocks the move notice: an address-change notice needs the address clients post papers to, and
Docketfern will not schedule one without it. Call forwarding and the banner are ours to change any day, before or
after the notice is live.

Priya decides all three. Until she has, build with your best pick for each, say which picks you made, and check them
with her.
