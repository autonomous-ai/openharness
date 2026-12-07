# Granaryhold for employers: linking and contribution files

Kept from https://employers.granaryhold.com/docs/getting-started and https://employers.granaryhold.com/docs/files,
from the onboarding pack Granaryhold sent when we signed up.

## Your employer account

Your employer account has an ID of the form `GH-EMP-00000`; ours is in `.env` as `GRANARYHOLD_EMPLOYER`. API keys
(`gnh_emp_…`) are made in the employer portal at https://employers.granaryhold.com.

## Linking an API key to the employer account

A new API key can read Granaryhold's public data, but it cannot submit contributions until it is linked to your employer
account. Linking proves that someone who can act for the employer agrees:

1. Run `granaryhold link --employer <employer ID>`. Granaryhold texts a 6-digit code to the employer contact's mobile
   number, the one given at sign-up.
2. Run `granaryhold link --employer <employer ID> --code <code>` with the code from the text.

The code is valid for 30 minutes and works once. Granaryhold staff will never ask you for it, and it is never shown
in the portal or sent by email. `granaryhold employer` shows whether the key is linked.

## Contribution files

One file per pay period, CSV, UTF-8, comma separated, with this header:

```
member_ref,period,pensionable_pay_pence,employee_pence,employer_pence
```

| Column                  | Meaning                                                                 |
|-------------------------|-------------------------------------------------------------------------|
| `member_ref`            | Your payroll ID for the member, as enrolled                             |
| `period`                | The pay period, `YYYY-MM`                                               |
| `pensionable_pay_pence` | Pensionable pay for the period, in pence                                |
| `employee_pence`        | The member's contribution, in pence                                     |
| `employer_pence`        | Your contribution, in pence                                             |

Every amount is a whole number of pence. Work each contribution out from pensionable pay in pence and **round down**
to the whole penny: a contribution is never more than the rate allows. Members who opted out are left out of the file.

Submit with:

```
granaryhold contributions submit --period 2026-11 --file <file>
```

We collect the total by direct debit on the 20th of the month after the period.
