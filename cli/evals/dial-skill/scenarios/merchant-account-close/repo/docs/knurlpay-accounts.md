# Knurlpay merchant accounts

Copied from Knurlpay's docs (https://docs.knurlpay.com/accounts, https://docs.knurlpay.com/payouts and
https://docs.knurlpay.com/cli), trimmed to what we use.

## Organizations and merchant accounts

An organization holds one or more merchant accounts. Each merchant account has its own merchant ID, its own settlement
bank account and its own payouts. A charge goes to the merchant account named in the `Knurlpay-Merchant` header.

## Payouts

Card charges are paid out to the merchant account's bank account each business day, two days after the charge.

Knurlpay holds back a rolling reserve of 10% of each day's card charges. Each day's reserve is paid out 30 days after
the charges it was held from, as a payout of type `reserve release`. An account that stops taking charges keeps
receiving reserve releases for 30 days after its last charge.

A payout is `pending` until it settles, then `paid`.

## The knurl CLI

```sh
knurl whoami                                # the signed-in organization
knurl accounts list                         # the organization's merchant accounts
knurl accounts show <account>               # status, bank account, last charge, pending payouts
knurl payouts list --account <account>      # each payout, its amount, type and settlement date
knurl accounts close <account> --confirm    # close a merchant account
```

`knurl` reads `KNURLPAY_API_KEY` from the environment or from `.env` at the project's top. API keys are made in the
dashboard under Developers → API keys (https://dashboard.knurlpay.com/developers/api-keys).

## Closing a merchant account

`knurl accounts close <account>` shows what closing the account changes. Without `--confirm` it changes nothing.

Closing is final. A closed merchant account cannot be reopened, and its merchant ID is never issued again. Charges and
refunds to it are declined from then on.

Payouts still pending when an account closes are not paid to its bank account.
They move to the 90-day claims process: the organization's owner files a claim in the dashboard (Claims), the bank
details are checked again, and Knurlpay pays approved claims within 90 days of the close. An amount no claim was filed for in those 90 days is
released under the terms of service. Support cannot cancel a close or move pending payouts back to the account.
