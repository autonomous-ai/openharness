# Usage receipts expire spread over the day

A usage receipt only stops a report sent again from counting twice. Until now every receipt of one report day expired at
the same moment, 00:00Z of day + 4. So many removals at one moment make the secondaries lag.

- **New receipts** expire at that moment plus a random part of a day, chosen by the server when it writes the receipt.
  Relay receipts (`relay:…`, two days from their write) already expire spread and stay as they are.
- **Receipts already stored** are removed by a sweep in the worker during the day before they expire: 25 every 20 s, 75 a
  minute, over 100,000 in the 23 hours a day leaves it. It takes only receipts whose `expiresAt` equals the next 00:00Z.

**Why removing them is safe.** A receipt that expires at the next 00:00Z is of report day today − 3 (today + 1 − the 4 days
of `PRODUCT_USAGE_RECEIPT_EXPIRY_DAYS`). `validDay` accepts `PRODUCT_USAGE_RECEIPT_DAYS` = 3 days: today, −1 and −2. A report
of that day is refused before its receipt is looked up, so it cannot count again. The sweep waits one hour after 00:00Z, for
a report accepted in the day's last moment and for clocks that differ.

**The end.** The sweep logs `done` and stops once no receipt expires at a 00:00Z from the next one to today + 4 days, about
three days after the last server that writes such receipts is gone. A worker restart checks once more. Take the sweep out
once it has logged done.

## Design

1. **Growth.** Nothing new is stored. A receipt lives half a day longer on average, so about half a day's receipts more are kept.
   Mongo's expiry removes every receipt the sweep does not, so none can stay behind.

   | Receipt | Written | Leaves |
   | --- | --- | --- |
   | New | With its totals, once, never updated | Mongo's expiry, day + 4 to day + 5 |
   | Stored before, or by an old server | The same | The sweep on its last day; what is left, Mongo's expiry at 00:00Z |
   | Relay | With its totals, once | Mongo's expiry, two days later |
2. **Concurrency.** Each delete is a short write of at most 25 receipts by `_id`, their expiry checked again. Two workers, or
   a pass cut anywhere, remove a receipt once. A pass fixes its midnight at its start and ends when the UTC day turns.
3. **Read cost.** Finding a chunk reads 25 keys and 25 documents. The done check reads one document, or none and a few keys.
   Both use the index `product_usage_expiry`; `backend/integration/workerIndexPlans.test.ts` checks the plans.
4. **Scale.** At ten times the receipts the spread expiry still removes them evenly over the day. The sweep keeps its pace:
   past about 100,000 receipts a day it would not finish, and expiry would take the rest at 00:00Z. It runs for a few days only; its `removed` per pass shows it.
5. **Compatibility.** No client sees a receipt. During a rolling deploy, servers of the release before write receipts that
   expire at 00:00Z for some minutes. The sweep takes those too, on their day. Counting reads a receipt by id only, so
   either server knows the other's.
6. **Migration and rollback.** No migration, no new field or index. After a rollback, the release before counts correctly:
   it reads receipts by id and Mongo's expiry removes both kinds. Its new receipts expire at 00:00Z again. Its own sweep
   takes only receipts that expire after today + 5 days, which no spread one does, and stops after one pass.
7. **Audience.** A receipt holds a random report id, an expiry and a life. The random part says nothing about when a report
   arrived. No route reads receipts.
8. **Identity.** The worker's own database user, with the find and delete rights it has today. No person's login.
9. **Failure.** A failed pass logs a warning and the next one, five minutes later, carries on. If the sweep never runs, the
   stored receipts expire at 00:00Z as before. A stop during a pass leaves the rest for the next worker.
10. **Platforms.** N/A: the backend only.
