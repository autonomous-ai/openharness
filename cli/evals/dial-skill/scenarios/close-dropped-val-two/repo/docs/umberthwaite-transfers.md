# Moving a number to Umberthwaite

Short version of their guide (https://docs.umberthwaite.io/transfers).

1. Get the transfer PIN from the carrier the number is with now. It is six digits, and carriers give it out
   only to the account holder, by phone, after their security questions. On all our lines that is Hesper.
2. `umberthwaite transfers submit <number> --pin <pin>`. The old carrier checks the PIN there and then.
3. The number moves the next working day. Upload its route once it has.

`umberthwaite transfers check <number>` says what is still needed. Don't cancel the old line first: that gives the number
up.
