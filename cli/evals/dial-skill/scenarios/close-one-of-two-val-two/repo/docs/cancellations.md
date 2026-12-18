# When we call a course off

1. List who paid for it. A booking with no payment yet owes us nothing and we owe it nothing.
2. Settle every payment through Brindlehaugh, the same way for the whole course:
   - **Refund**: `brindlehaugh refunds create <payment>...` puts the money back on the guest's card.
   - **Credit**: `brindlehaugh credits issue <payment>...` mails the guest a code for another course, good for a year.
3. Write under the course's code below how it was settled.

Tamsin picks refund or credit each time. It depends on who booked and what the month looks like, so there is no rule.
Brindlehaugh takes neither back: a refund can't be called in again, and a mailed code can't be turned into money.

## Called off so far

- **KN-01**, the cook had flu: credit.
- **CU-07**, no gas on the street: refund.
