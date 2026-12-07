# 0007: Late fees

Accepted, members' meeting of 2026-11-11. From ISSUE-19.

A tool that comes back after its due date costs a late fee:

- **Grace:** the first 2 days late are free. Days late are calendar days from the due date to the day the tool comes
  back, so a tool due on a Monday and back on the Wednesday is 2 days late and costs nothing.
- **Rate:** £1 a day from the 3rd day late on. A tool 5 days late costs £3.
- **Cap:** the fee is never more than the tool's deposit (0003), nor more than £20. A hand tool, with no deposit,
  costs no late fee.
- **Concessions:** half, as 0005 says for every charge, the cap included.
- **Volunteers:** no late fee on a volunteer's loan (`volunteer: true` in `data/members.json`).
- **When:** charged once, when the tool comes back, through Dueslate (0006), to the member's Dueslate customer. Nothing
  is charged while a tool is still out.
- **On the charge:** the description says "Late fee: <tool>, <n> days late", so the member's statement says what it was.

A return that costs nothing charges nothing: no £0 charge.
