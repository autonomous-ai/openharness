Our copy of https://help.coffermoss.com/business/statement-csv, taken November 2026.

# Statement downloads as CSV

## The layout from 1 November 2026

Statements downloaded from 1 November 2026 have one row a transaction, oldest first, under this header:

    Date,Type,Payee or payer,Reference,Paid in,Paid out,Balance

- **Date** is the day the transaction cleared, as `YYYY-MM-DD`.
- **Type** is one of `Faster payment`, `Standing order`, `Direct debit`, `Card payment`, `Cheque`, `Transfer`,
  `Interest` or `Charge`.
- **Payee or payer** is the name the other bank sent us, up to 18 characters. A name with a comma in it is quoted.
- **Reference** is the reference the payer gave, up to 18 characters, or empty.
- **Paid in** and **Paid out** are amounts in pounds with two decimals and no sign; one of the two is empty.
- **Balance** is the balance after the transaction. One of 1,000 or more has a comma and is quoted.

A statement starts like this:

    Date,Type,Payee or payer,Reference,Paid in,Paid out,Balance
    2026-11-03,Faster payment,J SMITH,INV 1182,120.00,,"1,620.40"
    2026-11-04,Card payment,"HARBOUR FUELS, LTD",,,46.10,"1,574.30"
    2026-11-05,Standing order,R PATEL,RENT NOV,,650.00,924.30

## The layout before 1 November 2026

Statements of transactions before 1 November 2026 keep the earlier layout:

    Date,Description,Amount,Balance

- **Date** is `DD/MM/YYYY`.
- **Description** is the transaction's type, the other side's name and the reference, in capitals, as one field.
- **Amount** is negative for money out. **Balance** has no comma separator.
