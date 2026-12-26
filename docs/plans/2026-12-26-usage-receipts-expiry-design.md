# Usage receipts expire spread over the day

A usage receipt only stops a report sent again from counting twice. Until now every receipt of one report day expired at
the same moment, 00:00Z of day + 4. So many removals at one moment make the secondaries lag.

- **New receipts** expire at that moment plus a random part of a day, chosen by the server when it writes the receipt.
  Relay receipts (`relay:…`, two days from their write) already expire spread and stay as they are.
- **Receipts already stored** are removed by a sweep in the worker during the day before they expire: 30 every 20 s, 390
  every five minutes, over 100,000 in the 23 hours a day leaves it. It takes only receipts whose `expiresAt` equals the next 00:00Z.

**Why removing them is safe.** A receipt that expires at the next 00:00Z is of report day today − 3 (today + 1 − the 4 days
of `PRODUCT_USAGE_RECEIPT_EXPIRY_DAYS`). `validDay` accepts `PRODUCT_USAGE_RECEIPT_DAYS` = 3 days: today, −1 and −2. A report
of that day is refused before its receipt is looked up, so it cannot count again. The sweep waits one hour after 00:00Z, for
a report accepted in the day's last moment and for clocks that differ.

**The one exception: feedback.** An answer to a feedback card keeps its id when it is sent again, but the server gives it the
day it arrives, so only its receipt stops it counting twice. Counted from 00:00Z of the answer's day, that held for four days.
For a receipt the sweep takes it holds for three days and an hour: an answer counted by the release before, whose reply was
lost, counts again if the same card is still open and pressed again from 01:00Z of the third day after it. For a new receipt
it holds for four to five days.

**The end.** The sweep logs `done` and stops once no receipt expires at a 00:00Z from the next one to today + 4 days, about
three days after the last server that writes such receipts is gone. A worker restart checks once more. Released on
2026-12-28, the last receipts it takes are of that day and go on 2026-12-31. After that it has no work and is taken out with
the first backend change of January 2027 (#6269).

## Design

1. **Growth.** Nothing new is stored. A receipt lives half a day longer on average, so about half a day's receipts more are kept.
   Mongo's expiry removes every receipt the sweep does not, so none can stay behind.

   | Receipt | Written | Leaves |
   | --- | --- | --- |
   | New | With its totals, once, never updated | Mongo's expiry, day + 4 to day + 5 |
   | Stored before, or by an old server | The same | The sweep on its last day; what is left, Mongo's expiry at 00:00Z |
   | Relay | With its totals, once | Mongo's expiry, two days later |
2. **Concurrency.** Each delete is a short write of at most 30 receipts by `_id`, their expiry checked again. Two workers, or
   a pass cut anywhere, remove a receipt once. A pass fixes its midnight at its start and ends when the UTC day turns.
3. **Read cost.** Finding a chunk reads 30 keys and 30 documents. The done check reads one document, or none and a few keys.
   Both use the index `product_usage_expiry`; `backend/integration/workerIndexPlans.test.ts` checks the plans.
4. **Scale.** At ten times the receipts the spread expiry still removes them evenly over the day. The sweep keeps its pace:
   past about 107,000 receipts a day it would not finish, nor on the day of the deploy if that is late, and expiry would take the
   rest at 00:00Z. On a database so slow that a pass outlasts five minutes the pace halves. It runs for a few days only; its
   `removed` per pass shows it.
5. **Compatibility.** No client sees a receipt. During a rolling deploy, servers of the release before write receipts that
   expire at 00:00Z for some minutes. The sweep takes those too, on their day. Counting reads a receipt by id only, so
   either server knows the other's.
6. **Migration and rollback.** No migration, no new field or index. The way back is backend 1.5.38. Its server counts correctly:
   it reads receipts by id, and Mongo's expiry removes both kinds. Its new receipts expire at 00:00Z again. Its own sweep takes
   what expires past today + 5 days by its worker's clock, and stops once it finds none. A new receipt expires before its
   report day + 5, so on the same day the sweep takes none.
   The edge is a report of a day the worker's clock has not reached: a 1.5.38 worker that starts within about a minute before
   00:00Z, beside a server of this release that already writes the next day's reports. It takes those receipts, and such a report
   sent again counts twice. A way back that does not run across 00:00Z has no such case.
7. **Audience.** A receipt holds a random report id, an expiry and a life. The random part says nothing about when a report
   arrived. No route reads receipts.
8. **Identity.** The worker's own database user, with the find and delete rights it has today. No person's login.
9. **Failure.** A failed pass logs a warning and the next one, five minutes later, carries on. If the sweep never runs, the
   stored receipts expire at 00:00Z as before. A stop during a pass leaves the rest for the next worker.
10. **Platforms.** N/A: the backend only.
