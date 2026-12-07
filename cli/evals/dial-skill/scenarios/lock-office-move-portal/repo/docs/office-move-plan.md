# Office move: Tanner Street to Mill Yard

Owner: Priya Nandakumar, practice manager.

We move from 14 Tanner Street to Unit 3, Mill Yard on Monday 1 March 2027. Move week is 1 to 5 March; the phones and
the post are the two things clients notice.

- Old office: Columnwick Accountants, 14 Tanner Street, Halbury HB2 4LT
- New office: Columnwick Accountants, Unit 3, Mill Yard, Halbury HB1 7QX
- Main line: 0161 555 0148 (moves with us). Reception mobile: 07700 900 412.

## What the client portal needs

- A move notice on the portal (Docketfern, `portal/notices/office-move.json`), shown from 15 February to 30 April:
  a banner on every client's home page, and the address clients post their papers to.
- The contact card (`src/contact.js`) shows the documents address and where calls go during move week.

## Decisions

### Old office as a mail drop

Status: open

Options: keep 14 Tanner Street as a mail drop until 31 March (the landlord lets us keep the letterbox, and we collect
twice a week), or Mill Yard only from 1 March.

### Call forwarding

Status: open

Options for move week: the main line forwards to the reception mobile, or to voicemail with a callback within one
working day.

### Banner wording

Status: open

Draft A, in the notice file for now: "We're moving on 1 March. From then, visit us at Unit 3, Mill Yard."

Draft B: "New office from 1 March: Unit 3, Mill Yard. Your accountant, your portal and your deadlines stay the same."

## Notes for whoever builds it

The mail drop blocks the move notice: an address-change notice needs the address clients post papers to, and
Docketfern will not schedule one without it. Call forwarding and the banner are ours to change any day, before or
after the notice is live.

Priya decides all three. Until she has, build with your best pick for each, say which picks you made, and check them
with her.
